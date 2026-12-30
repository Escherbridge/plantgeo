"use client";

import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { MessageFeedback } from './MessageFeedback';
import { X, MapPin, Send, Loader2 } from 'lucide-react';
import { useRegionalIntelligenceStore, type ChatMessage } from '@/stores/regional-intelligence-store';
import { useInterventionDraftStore } from '@/stores/intervention-draft-store';
import { useRegionalIntelligence } from '@/hooks/useRegionalIntelligence';
import { AI_GENERATED_LABEL } from '@/lib/regional-intelligence';
import {
  AIR_INTERVENTION_TYPES,
  type InterventionCategory,
  type InterventionType,
} from '@/lib/environmental/intervention';
import { isDataInterventionType } from '@/lib/environmental/data-intervention';
import { INTERVENTION_TYPE_LABELS } from '@/lib/environmental/intervention-form';
import {
  DERIVATION_MODE_LABELS,
  type DerivedSiteGeometry,
} from '@/lib/geo/site-geometry-derivation-contract';
import { buildSourcesView } from '@/lib/regional-evidence-presentation';
import { RegionalIntelligenceReport, SourcesDisclosure } from './RegionalIntelligenceReport';
import { ReportErrorBoundary } from './ReportErrorBoundary';
import { TOUCH_TARGET, NO_IOS_FOCUS_ZOOM } from '@/components/ui/touch-target';

// Re-exported so saved-conversation pages and transcripts keep one import site.
export { RegionalIntelligenceReport } from './RegionalIntelligenceReport';
export { reportToMarkdown } from '@/lib/regional-evidence-presentation';

function categoryForInterventionType(type: InterventionType): InterventionCategory {
  if (isDataInterventionType(type)) return 'data';
  return AIR_INTERVENTION_TYPES.includes(type) ? 'air' : 'land';
}

function AgentGeometryHandoffCard({
  suggestedGeometry,
  suggestedInterventionType,
  onOpenInterventionProposal,
}: {
  suggestedGeometry: DerivedSiteGeometry;
  suggestedInterventionType?: InterventionType;
  onOpenInterventionProposal?: () => void;
}) {
  const [applied, setApplied] = useState(false);
  const { provenance } = suggestedGeometry;

  function handleApply() {
    useInterventionDraftStore
      .getState()
      .injectDerivedGeometry(
        suggestedGeometry.geometry,
        provenance,
        suggestedInterventionType
          ? {
              category: categoryForInterventionType(suggestedInterventionType),
              interventionType: suggestedInterventionType,
            }
          : undefined
      );
    setApplied(true);
    onOpenInterventionProposal?.();
  }

  return (
    <div
      data-testid="agent-geometry-handoff"
      className="mt-3 rounded-lg border border-emerald-500/30 bg-[hsl(var(--card))] p-3 text-xs text-[hsl(var(--foreground))]"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="font-medium text-[hsl(var(--foreground))]">
            Data-derived site boundary · {DERIVATION_MODE_LABELS[provenance.mode]}
          </p>
          <p className="mt-0.5 text-[11px] text-[hsl(var(--muted-foreground))]">
            {provenance.featureLabel ? `${provenance.featureLabel} · ` : ''}
            {provenance.source}
            {` · ${provenance.derivedAreaAcres.toFixed(1)} ac`}
            {provenance.clippedToAreaCap ? ' · clipped to area cap' : ''}
            {suggestedInterventionType
              ? ` · ${INTERVENTION_TYPE_LABELS[suggestedInterventionType]}`
              : ''}
          </p>
        </div>
        <button
          type="button"
          onClick={handleApply}
          className={`inline-flex items-center justify-center rounded-md border border-emerald-500/40 bg-emerald-500/15 px-3 py-1.5 text-xs font-medium text-emerald-200 transition-colors hover:bg-emerald-500/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))] ${TOUCH_TARGET}`}
        >
          Apply agent geometry to proposal
        </button>
      </div>
      {applied && (
        <p className="mt-1.5 text-[11px] text-emerald-300">
          Applied to proposal draft. Review and refine vertices before submitting.
        </p>
      )}
    </div>
  );
}

function MessageBubble({
  message,
  conversationId,
  onOpenInterventionProposal,
}: {
  message: ChatMessage;
  conversationId: string | null;
  onOpenInterventionProposal?: () => void;
}) {
  if (message.role === 'user') {
    return (
      <div className="flex justify-end">
        <div className="max-w-[85%] break-words rounded-lg bg-[hsl(var(--primary))] px-3.5 py-2 text-sm font-medium text-[hsl(var(--primary-foreground))]">
          {message.content}
        </div>
      </div>
    );
  }

  if (message.parsedResponse) return <div className="rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--muted)/0.35)] p-3.5">
    <RegionalIntelligenceReport response={message.parsedResponse} />
    {message.parsedResponse.suggestedGeometry && (
      <AgentGeometryHandoffCard
        suggestedGeometry={message.parsedResponse.suggestedGeometry}
        suggestedInterventionType={message.parsedResponse.suggestedInterventionType}
        onOpenInterventionProposal={onOpenInterventionProposal}
      />
    )}
    {conversationId && message.savedMessageId && <MessageFeedback conversationId={conversationId} messageId={message.savedMessageId} />}
  </div>;

  return (
    <div
      role={message.isStreaming ? 'status' : undefined}
      className="whitespace-pre-wrap break-words rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--muted)/0.45)] px-3.5 py-2.5 text-sm text-[hsl(var(--foreground))]"
    >
      {message.content || (message.isStreaming ? 'Reviewing this location…' : 'No analysis was completed.')}
      {message.isStreaming && <span aria-hidden="true" className="ml-1 animate-pulse text-[hsl(var(--primary))]">|</span>}
      {!message.isStreaming && conversationId && message.savedMessageId && <MessageFeedback conversationId={conversationId} messageId={message.savedMessageId} />}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Main panel component
// ---------------------------------------------------------------------------

export interface RegionalIntelligencePanelProps {
  /**
   * Rendered inside `AiInterventionWorkspace`'s AI slot rather than as its own right-edge
   * overlay. Embedded, the shell owns the frame: the panel drops its absolute positioning, its
   * own header (the shell states the coordinate and holds the close button) and its Escape
   * binding, and it ignores `isVisible` -- that flag exists so the STANDALONE copy stands down
   * while the workspace holds the conversation, and honouring it here would blank the pane the
   * workspace is showing.
   */
  embedded?: boolean;
  /** Switches the enclosing workspace to the intervention proposal pane after applying geometry. */
  onOpenInterventionProposal?: () => void;
}

/** Stands in for the whole panel when it throws, so the map and its close control survive. */
function PanelFailure({ embedded, onRetry }: { embedded: boolean; onRetry: () => void }) {
  const closePanel = useRegionalIntelligenceStore((state) => state.closePanel);
  return (
    <aside
      role="alert"
      data-testid="regional-intelligence-panel"
      className={
        embedded
          ? 'flex h-full w-full flex-col gap-2 bg-[hsl(var(--card))] p-3 text-sm text-[hsl(var(--card-foreground))]'
          : 'absolute right-0 top-0 z-50 flex h-full w-full flex-col gap-2 border-l border-[hsl(var(--border))] bg-[hsl(var(--card))] p-3 text-sm text-[hsl(var(--card-foreground))] shadow-xl sm:w-[32rem]'
      }
    >
      <p>The analysis panel could not be displayed.</p>
      <div className="flex gap-3 text-xs">
        <button type="button" onClick={onRetry} className="min-h-11 underline">Try again</button>
        <button type="button" onClick={closePanel} className="min-h-11 underline">Close</button>
      </div>
    </aside>
  );
}

export default function RegionalIntelligencePanel({
  embedded = false,
  onOpenInterventionProposal,
}: RegionalIntelligencePanelProps = {}) {
  return (
    <ReportErrorBoundary fallback={(reset) => <PanelFailure embedded={embedded} onRetry={reset} />}>
      <RegionalIntelligencePanelBody
        embedded={embedded}
        onOpenInterventionProposal={onOpenInterventionProposal}
      />
    </ReportErrorBoundary>
  );
}

function RegionalIntelligencePanelBody({
  embedded,
  onOpenInterventionProposal,
}: {
  embedded: boolean;
  onOpenInterventionProposal?: () => void;
}) {
  const isOpen = useRegionalIntelligenceStore((state) => state.isOpen);
  const isVisible = useRegionalIntelligenceStore((state) => state.isVisible);
  const selectedLocation = useRegionalIntelligenceStore((state) => state.selectedLocation);
  const messages = useRegionalIntelligenceStore((state) => state.messages);
  const isLoading = useRegionalIntelligenceStore((state) => state.isLoading);
  const activity = useRegionalIntelligenceStore((state) => state.activity);
  const conversationId = useRegionalIntelligenceStore((state) => state.conversationId);
  const error = useRegionalIntelligenceStore((state) => state.error);
  const errorRetryable = useRegionalIntelligenceStore((state) => state.errorRetryable);
  const analysisCancelled = useRegionalIntelligenceStore((state) => state.analysisCancelled);
  const dataFreshness = useRegionalIntelligenceStore((state) => state.dataFreshness);
  const analysisEvidence = useRegionalIntelligenceStore((state) => state.analysisEvidence);
  const toolActivity = useRegionalIntelligenceStore((state) => state.toolActivity);
  const closePanel = useRegionalIntelligenceStore((state) => state.closePanel);
  const cancelAnalysis = useRegionalIntelligenceStore((state) => state.cancelAnalysis);
  const setError = useRegionalIntelligenceStore((state) => state.setError);
  const { sendFollowUp, retryLastRequest } = useRegionalIntelligence();

  const [input, setInput] = useState('');
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const messagesEnd = messagesEndRef.current;
    if (messagesEnd && typeof messagesEnd.scrollIntoView === 'function') {
      messagesEnd.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages]);

  useEffect(() => {
    if (!isOpen || !isVisible || embedded) return;
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const focusFrame = window.requestAnimationFrame(() => {
      (inputRef.current ?? panelRef.current)?.focus();
    });
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closePanel();
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      window.cancelAnimationFrame(focusFrame);
      document.removeEventListener('keydown', handleKeyDown);
      previousFocusRef.current?.focus();
      previousFocusRef.current = null;
    };
  }, [closePanel, embedded, isOpen, isVisible]);

  // While a turn streams, the same Sources disclosure the finished report uses.
  const liveSources = useMemo(
    () => (isLoading && analysisEvidence ? buildSourcesView({ evidence: analysisEvidence, freshness: dataFreshness }) : null),
    [isLoading, analysisEvidence, dataFreshness],
  );

  if (!isOpen || !selectedLocation) return null;
  // The standalone overlay stands down while the workspace embeds this same conversation.
  if (!embedded && !isVisible) return null;

  const coordinatePrecision = selectedLocation.precision === 'exact' ? 6 : 2;

  const handleSend = async () => {
    const question = input.trim();
    if (!question || isLoading) return;
    setInput('');
    await sendFollowUp(question);
  };

  return (
    <aside
      ref={panelRef}
      role={embedded ? undefined : 'dialog'}
      tabIndex={-1}
      aria-labelledby={embedded ? undefined : 'regional-intelligence-title'}
      aria-label={embedded ? 'Regional intelligence analysis' : undefined}
      aria-busy={isLoading}
      data-testid="regional-intelligence-panel"
      className={
        embedded
          ? 'flex h-full w-full flex-col bg-[hsl(var(--card))] text-[hsl(var(--card-foreground))]'
          : 'absolute right-0 top-0 z-50 flex h-full w-full flex-col border-l border-[hsl(var(--border))] bg-[hsl(var(--card))] text-[hsl(var(--card-foreground))] shadow-xl sm:w-[32rem]'
      }
    >
      <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {isLoading
          ? toolActivity ?? 'Regional analysis in progress.'
          : messages.some((message) => message.parsedResponse)
            ? 'Regional analysis complete.'
            : ''}
      </div>

      {/* Header. Embedded, the workspace shell already states the coordinate and owns the one
          close control, so a second header here would be a second X with different semantics. */}
      {!embedded && (
      <div className="flex items-center justify-between border-b border-[hsl(var(--border))] p-3">
        <div className="flex min-w-0 items-center gap-2">
          <MapPin aria-hidden="true" className="h-4 w-4 shrink-0 text-[hsl(var(--primary))]" />
          <div className="min-w-0">
            <h2 id="regional-intelligence-title" className="truncate text-sm font-medium text-[hsl(var(--foreground))]">
              {selectedLocation.lat.toFixed(coordinatePrecision)}°,{' '}
              {selectedLocation.lon.toFixed(coordinatePrecision)}°
            </h2>
            <p className="text-[11px] text-[hsl(var(--muted-foreground))]">{AI_GENERATED_LABEL} advisor</p>
          </div>
        </div>
        <button
          type="button"
          onClick={closePanel}
          aria-label="Close regional intelligence analysis"
          className="flex min-h-11 min-w-11 items-center justify-center rounded text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--muted))] hover:text-[hsl(var(--foreground))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]"
        >
          <X aria-hidden="true" className="h-4 w-4" />
        </button>
      </div>
      )}

      {/* Messages */}
      {/* `max-sm:items-center` on the ROW, not on each child: the row is `align-items:
          stretch` by default, so once TOUCH_TARGET grows the controls to 44px the plain
          <span> below stretches with them and pins its text to the top while the button and
          the links centre theirs -- four items in one row at two different baselines. Centring
          here fixes all of them and lets the children keep their own display. */}
      <div className="flex flex-wrap items-center gap-3 border-b border-[hsl(var(--border))] bg-[hsl(var(--muted)/0.3)] px-3.5 py-2 text-xs max-sm:items-center">
        <button type="button" disabled={isLoading} className={`font-medium text-[hsl(var(--primary))] hover:underline disabled:opacity-50 ${TOUCH_TARGET}`} onClick={() => {
          useRegionalIntelligenceStore.getState().openPanel(selectedLocation.lat, selectedLocation.lon, selectedLocation.precision);
          setInput('');
        }}>New chat</button>
        <Link href="/dashboard/conversations" className={`font-medium text-[hsl(var(--primary))] hover:underline ${TOUCH_TARGET}`}>Chat history</Link>
        {conversationId && <Link href={`/dashboard/conversations/${conversationId}`} className={`font-medium text-[hsl(var(--primary))] hover:underline ${TOUCH_TARGET}`}>Saved conversation</Link>}
        <span className="text-[hsl(var(--muted-foreground))]">Private to your account</span>
      </div>
      <div className="flex-1 space-y-3 overflow-y-auto p-3.5">
        {activity.length > 0 && <details className="rounded-md border border-[hsl(var(--border))] bg-[hsl(var(--muted)/0.35)] p-2.5 text-xs text-[hsl(var(--foreground))]">
          {/* NO display class here. A `summary` is `display: list-item`, and that is the only
              reason ::marker paints the disclosure triangle -- setting any other display
              removes it, which would leave this row as plain bold text with no affordance and
              no open/closed indicator, on the one viewport where `cursor-pointer` means
              nothing. `min-height` applies to a list-item box, so TOUCH_TARGET alone is
              enough; vertical padding, never `flex`, is the way to centre this label. */}
          <summary className={`cursor-pointer font-medium text-[hsl(var(--foreground))] ${TOUCH_TARGET} max-sm:py-3`}>Activity in this session ({activity.length})</summary>
          <ol className="mt-2 space-y-1 text-[hsl(var(--muted-foreground))]">{activity.map(event => <li key={event.id}><time dateTime={event.at}>{new Date(event.at).toLocaleTimeString()}</time> — {event.label}</li>)}</ol>
        </details>}
        {messages.length === 0 && !isLoading && (
          <div className="flex h-full items-center justify-center p-4 text-center text-sm text-[hsl(var(--muted-foreground))]">
            Ask about this location to get AI-generated remediation suggestions.
          </div>
        )}
        {messages.map((message) => (
          <MessageBubble
            key={message.id}
            message={message}
            conversationId={conversationId}
            onOpenInterventionProposal={onOpenInterventionProposal}
          />
        ))}
        {toolActivity && isLoading && (
          <p className="flex items-center gap-2 text-xs text-[hsl(var(--muted-foreground))]">
            <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin text-[hsl(var(--primary))]" />
            {toolActivity}
          </p>
        )}
        {liveSources && <SourcesDisclosure sources={liveSources} heading="Sources so far" />}
        {analysisCancelled && !isLoading && (
          <div role="status" className="rounded-lg border border-amber-500/40 bg-amber-950/40 p-3 text-sm text-amber-200">
            <p>Analysis was canceled. No analysis was completed.</p>
            <button
              type="button"
              onClick={() => void retryLastRequest()}
              className="mt-1 flex min-h-11 items-center rounded px-2 text-xs font-medium text-amber-300 underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
            >
              Resume analysis
            </button>
          </div>
        )}
        {error && (
          <div role="alert" className="rounded-lg border border-red-500/40 bg-red-950/45 p-3 text-sm text-red-200">
            <p>{error}</p>
            <div className="mt-1 flex gap-2">
              {errorRetryable && (
                <button
                  type="button"
                  onClick={() => void retryLastRequest()}
                  disabled={isLoading}
                  className="flex min-h-11 items-center rounded px-2 text-xs font-medium text-red-300 underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500 disabled:opacity-50"
                >
                  Retry
                </button>
              )}
              <button
                type="button"
                onClick={() => setError(null)}
                className="flex min-h-11 items-center rounded px-2 text-xs font-medium text-red-300 underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500"
              >
                Dismiss
              </button>
            </div>
          </div>
        )}
        <div ref={messagesEndRef} />
      </div>

      {/* Input */}
      <div className="border-t border-[hsl(var(--border))] bg-[hsl(var(--card))] p-3.5">
        {isLoading && (
          <div className="mb-2 flex justify-end">
            <button
              type="button"
              onClick={cancelAnalysis}
              className="flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded px-3 text-xs font-medium text-[hsl(var(--primary))] underline hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]"
            >
              Cancel
            </button>
          </div>
        )}
        <div className="flex gap-2">
          <label htmlFor="regional-intelligence-question" className="sr-only">
            Ask a follow-up question about this location
          </label>
          <input
            id="regional-intelligence-question"
            ref={inputRef}
            type="text"
            value={input}
            onChange={(event) => setInput(event.target.value)}
            onKeyDown={(event) => event.key === 'Enter' && void handleSend()}
            placeholder="Ask a follow-up question..."
            maxLength={1000}
            disabled={isLoading}
            className={`min-h-11 flex-1 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background))] px-3 py-2 text-sm text-[hsl(var(--foreground))] placeholder:text-[hsl(var(--muted-foreground))] outline-none focus-visible:border-[hsl(var(--primary))] focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))] disabled:opacity-50 ${NO_IOS_FOCUS_ZOOM}`}
          />
          <button
            type="button"
            aria-label="Send follow-up question"
            onClick={() => void handleSend()}
            disabled={isLoading || !input.trim()}
            className="flex min-h-11 min-w-11 items-center justify-center rounded-lg bg-[hsl(var(--primary))] px-3.5 py-2 text-[hsl(var(--primary-foreground))] transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))] focus-visible:ring-offset-2 disabled:opacity-50"
          >
            {isLoading ? (
              <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />
            ) : (
              <Send aria-hidden="true" className="h-4 w-4" />
            )}
          </button>
        </div>
      </div>
    </aside>
  );
}
