export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

import { NextRequest } from 'next/server';
import { z } from 'zod';
import { getServerSession } from '@/lib/server/auth';
import { parseBoundedJson } from '@/lib/server/security/ingress';
import { assembleRegionalContext } from '@/lib/server/services/regional-context';
import { streamRegionalIntelligence } from '@/lib/server/services/ai-prompt';
import { providerErrorDiagnostic } from '@/lib/server/services/ai-provider-diagnostics';
import {
  openConversation,
  recordExchange,
} from '@/lib/server/services/ai-conversations';
import { remediationReportSchema, reportWarehouseEvidenceIssues } from '@/lib/server/services/remediation-report';
import { readRegionalAnalysisEvidence } from '@/lib/regional-analysis-evidence';
import type { RegionalAnalysisEvidence } from '@/lib/regional-intelligence';
import {
  ANALYSIS_TIME_SCALES,
  DEFAULT_ANALYSIS_WINDOW,
  isValidLayerWindow,
  isWindowedLayerId,
} from '@/lib/regional-analysis-selection';
import { SAVED_DEFAULT_QUESTION } from '@/lib/server/services/regional-analysis-workflow';
import { deriveRecommendedSiteGeometry } from '@/lib/server/services/site-geometry-derivation';
export { remediationReportSchema } from '@/lib/server/services/remediation-report';
import {
  REGIONAL_INTELLIGENCE_INACTIVE_MESSAGE,
  REGIONAL_INTELLIGENCE_SERVING_STATE,
  reserveRegionalIntelligenceUsage,
} from '@/lib/server/security/regional-intelligence-access';

const MAX_BODY_BYTES = 16 * 1024;
// Single source of truth (wave-2 fix-stage review): `regional-analysis-workflow.ts` filters this
// exact literal back out of the S1 `user_question` seed, so it must never drift from this one here.
const DEFAULT_QUESTION = SAVED_DEFAULT_QUESTION;

/** Bounded catalogue headroom; see hooks/AGENTS.md for selection propagation. */
export const MAX_VIEWED_LAYERS = 64;

const CALENDAR_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const calendarDaySchema = z.string().regex(CALENDAR_DATE_PATTERN).refine((day) => {
  const date = new Date(`${day}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === day;
});

/** One layer row's own day. `hasDataOnDate` is the client's claim, cross-checked server-side. */
const viewedLayerSchema = z
  .object({
    layer: z.string().trim().min(1).max(64),
    date: calendarDaySchema,
    hasDataOnDate: z.boolean(),
  })
  .strict();

/** One dated layer's own trailing window: calendar days, end ≥ start, at most 366 days inclusive. */
const layerWindowSchema = z
  .object({ rangeStart: calendarDaySchema, rangeEnd: calendarDaySchema })
  .strict()
  .refine(isValidLayerWindow);

export const requestSchema = z.object({
  lat: z.number().min(-90).max(90),
  lon: z.number().min(-180).max(180),
  question: z.string().max(1000).optional(),
  conversationId: z.string().uuid().optional(),
  // Optional on purpose: a client built before per-layer dates, and a map with every layer
  // switched off, both send nothing, and both must still get an answer.
  viewedLayers: z.array(viewedLayerSchema).max(MAX_VIEWED_LAYERS).optional(),
  analysisSelection: z.object({
    timeScale: z.enum(ANALYSIS_TIME_SCALES),
    rangeSteps: z.number().int().min(1).max(10),
    zoom: z.number().min(0).max(22),
    cropCoverReleaseDay: calendarDaySchema.optional(),
    layerDays: z.record(z.string().min(1).max(64), calendarDaySchema)
      .refine((days) => Object.keys(days).length <= MAX_VIEWED_LAYERS),
    // Keyed by a registry toggle that names a warehouse stream; any other key is refused.
    layerWindows: z.record(z.string().max(64).refine(isWindowedLayerId), layerWindowSchema)
      .refine((windows) => Object.keys(windows).length <= MAX_VIEWED_LAYERS)
      .optional(),
  }).strict().optional(),
  locationConsent: z
    .object({
      precision: z.enum(['approximate', 'exact']),
      confirmed: z.literal(true),
    })
    .strict(),
});

let activeRequests = 0;

function maximumConcurrentRequests(): number {
  const configured = Number(
    process.env.REGIONAL_INTELLIGENCE_MAX_CONCURRENT_PER_REPLICA
  );
  return Number.isInteger(configured) && configured > 0
    ? Math.min(configured, 16)
    : 4;
}

/** Reserves bounded per-replica capacity before regional context assembly. */
export function acquireRegionalIntelligenceCapacity(): boolean {
  if (activeRequests >= maximumConcurrentRequests()) return false;
  activeRequests += 1;
  return true;
}

/** Releases one regional-intelligence capacity reservation. */
export function releaseRegionalIntelligenceCapacity(): void {
  activeRequests = Math.max(0, activeRequests - 1);
}

function jsonResponse(
  body: Record<string, unknown>,
  status: number,
  extraHeaders: Record<string, string> = {}
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Cache-Control': 'no-store',
      'Content-Type': 'application/json',
      'X-Content-Type-Options': 'nosniff',
      ...extraHeaders,
    },
  });
}

function sse(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

export async function POST(request: NextRequest) {
  if (REGIONAL_INTELLIGENCE_SERVING_STATE !== 'active') {
    return jsonResponse(
      { error: REGIONAL_INTELLIGENCE_INACTIVE_MESSAGE, retryable: false },
      503
    );
  }

  const session = await getServerSession();
  const userId = (session?.user as { id?: string } | undefined)?.id;
  if (!userId) {
    return jsonResponse(
      { error: 'Authentication required', retryable: false },
      401
    );
  }

  // Gate on the key the agent actually sends. This checked ANTHROPIC_API_KEY until the provider
  // moved to OpenRouter; left as it was, the route would 503 with a configured provider, or -- far
  // worse -- serve with a stale Anthropic key present and fail deep inside the stream instead.
  if (!process.env.OPENROUTER_API_KEY?.trim()) {
    return jsonResponse(
      { error: 'Regional intelligence is not configured', retryable: false },
      503
    );
  }

  const bodyResult = await parseBoundedJson(request, MAX_BODY_BYTES);
  if (!bodyResult.ok) {
    return jsonResponse({ error: bodyResult.error, retryable: false }, bodyResult.status);
  }
  const parsedBody = requestSchema.safeParse(bodyResult.data);
  if (!parsedBody.success) {
    return jsonResponse({ error: 'Invalid request', retryable: false }, 400);
  }
  const body = parsedBody.data;

  // Reserve quota before any context assembly or model work, so a rejected
  // caller never costs an upstream query or a token.
  const entitlement = await reserveRegionalIntelligenceUsage(userId);
  if (!entitlement.allowed) {
    return jsonResponse(
      { error: entitlement.reason, retryable: entitlement.retryAfterSeconds !== null },
      entitlement.retryAfterSeconds === null ? 403 : 429,
      entitlement.retryAfterSeconds === null
        ? {}
        : { 'Retry-After': String(entitlement.retryAfterSeconds) }
    );
  }

  const approximate = body.locationConsent.precision === 'approximate';
  const lat = approximate ? Number(body.lat.toFixed(2)) : body.lat;
  const lon = approximate ? Number(body.lon.toFixed(2)) : body.lon;

  if (!acquireRegionalIntelligenceCapacity()) {
    return jsonResponse(
      { error: 'Regional intelligence is at capacity', retryable: true },
      503,
      { 'Retry-After': '5' }
    );
  }

  // The base run builds the site brief: the first turn of a conversation (no conversationId yet),
  // or any turn where the caller typed no question. A follow-up does NOT have the brief in its
  // history (conversation-history.ts replays only the saved question and report), so it is served
  // the cached brief with no read, or else only the one soil read; it never repeats the six other
  // point reads (regional-context.ts::assembleRegionalContext, soil/AGENTS.md §site-brief).
  const isBaseRun = !body.conversationId || !body.question?.trim();

  let capacityHandedToStream = false;
  try {
    let context: Awaited<ReturnType<typeof assembleRegionalContext>>;
    try {
      context = await assembleRegionalContext(lat, lon, body.viewedLayers ?? [], body.analysisSelection ?? {
        ...DEFAULT_ANALYSIS_WINDOW, zoom: 13,
        layerDays: Object.fromEntries((body.viewedLayers ?? []).map(({ layer, date }) => [layer, date])),
      }, isBaseRun);
    } catch (error) {
      console.error('[AI] context assembly failed', error);
      return jsonResponse(
        { error: 'Location context is unavailable', retryable: true },
        503
      );
    }

    const { payload, dataFreshness, contextIsEmpty, temporalContext } = context;
    const question = body.question?.trim() || DEFAULT_QUESTION;

    let conversation: Awaited<ReturnType<typeof openConversation>>;
    try {
      conversation = await openConversation({
        userId,
        conversationId: body.conversationId,
        lat,
        lon,
        geohash: payload.location.geohash,
        question: body.question,
      });
    } catch (error) {
      console.error('[AI] conversation open failed', error);
      return jsonResponse(
        { error: 'Could not start the conversation', retryable: true },
        503
      );
    }

    const abortController = new AbortController();
    request.signal.addEventListener('abort', () => abortController.abort());
    const encoder = new TextEncoder();

    const stream = new ReadableStream({
      async start(controller) {
        const send = (event: string, data: unknown) =>
          controller.enqueue(encoder.encode(sse(event, data)));

        try {
          send('context', {
            conversationId: conversation.id,
            dataFreshness,
            contextIsEmpty,
            quotaRemaining: entitlement.remaining,
          });

          let narration = '';
          let report: unknown;
          let webSources: { title: string; url: string }[] = [];
          let analysisEvidence: RegionalAnalysisEvidence | undefined;
          let refused = false;

          for await (const event of streamRegionalIntelligence(
            payload,
            dataFreshness,
            contextIsEmpty,
            temporalContext,
            conversation.history,
            // The raw trimmed question, never the DEFAULT_QUESTION fallback below: this value also
            // seeds the S1 `user_question` server_context (buildLiteratureServerContext), which must
            // carry only the user's own verbatim words, never server-authored filler. `ai-prompt.ts`
            // `buildUserMessage` supplies its own default text for the model-facing "Question" section.
            body.question?.trim() || undefined,
            abortController.signal
          )) {
            if (abortController.signal.aborted) break;

            switch (event.type) {
              case 'text':
                narration += event.text;
                send('delta', { text: event.text });
                break;
              case 'search':
                send('search', {
                  query: event.query,
                  resultCount: event.resultCount,
                });
                break;
              case 'sources':
                webSources = event.sources;
                break;
              case 'evidence': {
                const validatedEvidence = readRegionalAnalysisEvidence(event.evidence);
                if (validatedEvidence) {
                  analysisEvidence = validatedEvidence;
                  send('evidence', validatedEvidence);
                }
                break;
              }
              case 'report':
                report = event.report;
                break;
              case 'refusal':
                refused = true;
                break;
            }
          }

          if (abortController.signal.aborted) return;

          if (refused) {
            send('error', {
              message:
                'The assistant declined to answer this request. Try rephrasing it.',
              retryable: false,
            });
            return;
          }

          const parsed = remediationReportSchema.safeParse(report);
          if (!parsed.success) {
            console.error('[AI] report validation failed', parsed.error?.issues);
            send('error', {
              message: 'The analysis could not be completed. Please try again.',
              retryable: true,
            });
            return;
          }
          const warehouseIssues = reportWarehouseEvidenceIssues(parsed.data, payload, analysisEvidence, dataFreshness);
          if (warehouseIssues.length > 0) {
            console.error('[AI] report warehouse evidence validation failed', warehouseIssues);
            send('error', {
              message: 'The analysis could not be completed. Please try again.',
              retryable: true,
            });
            return;
          }

          let suggested: Awaited<ReturnType<typeof deriveRecommendedSiteGeometry>> = {};
          try {
            suggested = await deriveRecommendedSiteGeometry({
              lat,
              lon,
              strategies: parsed.data.remediation.map((item) => item.strategy),
              timeoutMs: 2_500,
              signal: abortController.signal,
            });
          } catch (error) {
            console.error('[AI] post-synthesis geometry derivation failed', error);
          }

          const answer = {
            aiGenerated: true as const,
            ...parsed.data,
            webSources,
            dataFreshness,
            ...(analysisEvidence ? { analysisEvidence } : {}),
            ...(suggested.suggestedGeometry
              ? { suggestedGeometry: suggested.suggestedGeometry }
              : {}),
            ...(suggested.suggestedInterventionType
              ? { suggestedInterventionType: suggested.suggestedInterventionType }
              : {}),
          };

          try {
            const saved = await recordExchange({
              conversationId: conversation.id,
              question,
              answer: narration.trim() || parsed.data.riskSummary.headline,
              structuredResponse: answer,
            });
            send('saved', saved);
          } catch (error) {
            // A persistence failure must not cost the user their answer.
            console.error('[AI] conversation persistence failed', error);
          }

          send('done', answer);
        } catch (error) {
          if (abortController.signal.aborted) return;
          console.error(
            '[AI] stream error',
            providerErrorDiagnostic(error)
          );
          send('error', {
            message: 'An error occurred processing your request.',
            retryable: true,
          });
        } finally {
          releaseRegionalIntelligenceCapacity();
          controller.close();
        }
      },
    });

    capacityHandedToStream = true;
    return new Response(stream, {
      headers: {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-store, no-transform',
        Connection: 'keep-alive',
        Vary: 'Cookie',
        'X-Accel-Buffering': 'no',
      },
    });
  } finally {
    if (!capacityHandedToStream) releaseRegionalIntelligenceCapacity();
  }
}
