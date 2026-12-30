"use client";

import { ChevronDown, HelpCircle } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { signOut, useSession } from "next-auth/react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useSavedGuestPlans } from "@/components/plans/YourGuestPlans";
import {
  editorialFocusRing,
  editorialFocusRingInverse,
} from "@/components/ui/editorial";
import { guestPlanEditPath } from "@/lib/plans/guest-plan-links";
import { cn } from "@/lib/utils";
import { useHelpTourStore } from "@/stores/help-tour-store";

const PRIMARY_NAVIGATION_ITEMS = [
  { href: "/", label: "Map" },
  { href: "/plan/new", label: "Plan a site" },
  { href: "/feed", label: "Feed" },
  { href: "/community", label: "Community" },
] as const;

const LEARN_NAVIGATION_ITEMS = [
  { href: "/guides", label: "Guides" },
  { href: "/site-types", label: "Site types" },
  { href: "/blog", label: "Blog" },
  { href: "/news", label: "News" },
  { href: "/about", label: "About" },
  { href: "/affiliate", label: "Become an affiliate" },
] as const;

/** Appended for expert/admin sessions only — mirrors expertProcedure at src/lib/server/trpc/init.ts. */
const MODERATION_NAV_ITEM = { href: "/moderation", label: "Moderation" } as const;
const MODERATION_ROLES = ["expert", "admin"];
const AFFILIATE_REVIEW_NAV_ITEM = {
  href: "/dashboard/admin/affiliates",
  label: "Review affiliates",
} as const;
const AFFILIATE_INVITE_NAV_ITEM = {
  href: "/dashboard/affiliate",
  label: "Your invite link",
} as const;

type NavigationItem = { href: string; label: string };

/** Nav chrome steps up from `text-label`; see src/components/layout/AGENTS.md §contrast. */
const navType = "font-editorial-label text-nav uppercase whitespace-nowrap";

/** Ink-filled controls carry the inverse ring — accent on ink is only 2.16:1. */
const solidControl = cn(
  "bg-ink text-paper transition-colors hover:bg-accent hover:text-accent-ink disabled:opacity-70",
  editorialFocusRingInverse
);

function isActiveRoute(pathname: string, href: string): boolean {
  if (href === "/") return pathname === "/";
  return pathname === href || pathname.startsWith(`${href}/`);
}

function Wordmark() {
  return (
    <Link
      href="/"
      className={cn(
        "flex h-full shrink-0 items-center pr-comfortable pl-page-inset font-editorial-display text-[0.9375rem] leading-none font-black tracking-[-0.04em] text-ink uppercase whitespace-nowrap",
        editorialFocusRing
      )}
    >
      <span>Plant</span>
      <span className="ml-hairline bg-accent px-hairline py-[0.15rem] text-accent-ink">
        Geo
      </span>
    </Link>
  );
}

function GuestPlanNav({ compact = false }: { compact?: boolean }) {
  const plans = useSavedGuestPlans();
  const labelId = useId();
  if (plans.length === 0) return null;
  if (plans.length === 1) {
    const plan = plans[0];
    return (
      <Link
        href={guestPlanEditPath(plan)}
        className={cn(
          compact
            ? "flex min-h-11 items-center rule-top-hairline border-t-rule-faint px-page-inset py-comfortable text-ink-muted hover:text-ink"
            : "flex h-full shrink-0 items-center rule-left-hairline rule-top-heavy border-l-rule-faint border-t-transparent px-comfortable text-ink-muted hover:border-t-rule-faint hover:text-ink",
          navType,
          editorialFocusRing
        )}
      >
        Your guest plan
      </Link>
    );
  }
  return (
    <div className={cn(compact ? "flex flex-col" : "relative flex h-full shrink-0 items-stretch")}>
      <p
        id={labelId}
        className={cn(
          "flex items-center text-ink",
          navType,
          compact ? "px-page-inset pt-comfortable" : "px-comfortable"
        )}
      >
        Your guest plans
      </p>
      <ul
        aria-labelledby={labelId}
        className={cn(
          "flex flex-col bg-paper",
          compact
            ? ""
            : "absolute top-full left-0 z-50 min-w-[16rem] rule-all-hairline border-rule"
        )}
      >
        {plans.map((plan) => (
          <li key={plan.publicId}>
            <Link
              href={guestPlanEditPath(plan)}
              className={cn(
                "flex min-h-11 items-center px-comfortable py-snug text-ink-muted hover:text-ink",
                navType,
                editorialFocusRing
              )}
            >
              {plan.title}
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

function NavDropdown({
  label,
  items,
  pathname,
  align = "left",
}: {
  label: string;
  items: readonly NavigationItem[];
  pathname: string;
  align?: "left" | "right";
}) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuId = useId();

  const hasActiveChild = items.some((item) => isActiveRoute(pathname, item.href));

  useEffect(() => {
    setOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!open) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        setOpen(false);
        buttonRef.current?.focus();
      }
    }
    function onPointerDown(e: PointerEvent) {
      if (e.target instanceof Node && containerRef.current?.contains(e.target)) return;
      setOpen(false);
    }
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [open]);

  return (
    <div ref={containerRef} className="relative flex h-full shrink-0 items-stretch">
      <button
        ref={buttonRef}
        type="button"
        aria-expanded={open}
        aria-controls={menuId}
        onClick={() => setOpen((v) => !v)}
        className={cn(
          "flex h-full shrink-0 items-center gap-1.5 rule-left-hairline rule-top-heavy border-l-rule-faint px-comfortable transition-colors",
          navType,
          hasActiveChild || open
            ? "border-t-accent text-ink"
            : "border-t-transparent text-ink-muted hover:border-t-rule-faint hover:text-ink",
          editorialFocusRing
        )}
      >
        <span>{label}</span>
        <ChevronDown
          className={cn("h-3.5 w-3.5 transition-transform", open && "rotate-180")}
          aria-hidden="true"
        />
      </button>

      <div
        id={menuId}
        hidden={!open}
        className={cn(
          "absolute top-full z-50 min-w-[13.5rem] rule-all-hairline border-rule bg-paper shadow-lg",
          align === "right" ? "right-0" : "left-0"
        )}
      >
        <ul className="flex flex-col py-1">
          {items.map((item) => {
            const active = isActiveRoute(pathname, item.href);
            return (
              <li key={item.href}>
                <Link
                  href={item.href}
                  aria-current={active ? "page" : undefined}
                  onClick={() => setOpen(false)}
                  className={cn(
                    "flex min-h-10 items-center justify-between px-comfortable py-2 transition-colors hover:bg-rule-faint/20",
                    navType,
                    active ? "text-ink" : "text-ink-muted hover:text-ink",
                    editorialFocusRing
                  )}
                >
                  <span>{item.label}</span>
                  {active && <span aria-hidden className="h-1.5 w-4 bg-accent" />}
                </Link>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}

function DesktopNavigation({ pathname }: { pathname: string }) {
  return (
    <nav aria-label="Primary" className="hidden h-full min-w-0 items-stretch md:flex">
      {PRIMARY_NAVIGATION_ITEMS.map((item) => {
        const active = isActiveRoute(pathname, item.href);
        return (
          <Link
            key={item.href}
            href={item.href}
            aria-current={active ? "page" : undefined}
            className={cn(
              "flex h-full shrink-0 items-center rule-left-hairline rule-top-heavy border-l-rule-faint px-comfortable transition-colors",
              navType,
              active
                ? "border-t-accent text-ink"
                : "border-t-transparent text-ink-muted hover:border-t-rule-faint hover:text-ink",
              editorialFocusRing
            )}
          >
            {item.label}
          </Link>
        );
      })}
      <NavDropdown label="Learn" items={LEARN_NAVIGATION_ITEMS} pathname={pathname} />
      <GuestPlanNav />
    </nav>
  );
}

function HelpNavButton({ compact = false, onOpen }: { compact?: boolean; onOpen?: () => void }) {
  const helpOpen = useHelpTourStore((s) => s.helpOpen);
  const toggleHelp = useHelpTourStore((s) => s.toggleHelp);

  return (
    <button
      type="button"
      data-tour="help-button"
      aria-expanded={helpOpen}
      onClick={() => {
        toggleHelp();
        onOpen?.();
      }}
      className={cn(
        "flex shrink-0 items-center gap-1.5 transition-colors",
        navType,
        compact
          ? "min-h-11 w-full rule-top-hairline border-t-rule-faint px-page-inset py-comfortable text-ink hover:text-accent"
          : "h-full rule-left-hairline rule-top-heavy border-l-rule-faint px-comfortable",
        !compact &&
          (helpOpen
            ? "border-t-accent text-ink"
            : "border-t-transparent text-ink-muted hover:border-t-rule-faint hover:text-ink"),
        editorialFocusRing
      )}
    >
      <HelpCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
      <span>Help</span>
    </button>
  );
}

function SignedOutActions({ compact }: { compact?: boolean }) {
  return (
    <Link
      href="/login"
      className={cn(
        "flex shrink-0 items-center px-comfortable",
        navType,
        solidControl,
        compact ? "mx-page-inset h-11 justify-center" : "h-full",
        editorialFocusRingInverse
      )}
    >
      Log in
    </Link>
  );
}

function SignedInActions({
  identity,
  roleItems,
  pathname,
  compact,
}: {
  identity: string;
  roleItems: readonly NavigationItem[];
  pathname: string;
  compact?: boolean;
}) {
  const [signingOut, setSigningOut] = useState(false);
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuId = useId();

  useEffect(() => {
    setOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!open || compact) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        setOpen(false);
        buttonRef.current?.focus();
      }
    }
    function onPointerDown(e: PointerEvent) {
      if (e.target instanceof Node && containerRef.current?.contains(e.target)) return;
      setOpen(false);
    }
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [open, compact]);

  async function handleSignOut() {
    if (signingOut) return;
    setSigningOut(true);
    await signOut({ callbackUrl: "/" });
  }

  const accountLinks: NavigationItem[] = [
    { href: "/dashboard", label: "Dashboard" },
    { href: "/dashboard/org", label: "Organization" },
    ...roleItems,
  ];

  if (compact) {
    return (
      <div className="flex flex-col">
        <span title={identity} className={cn("px-page-inset pb-snug text-ink-muted", navType)}>
          {identity}
        </span>

        {accountLinks.map((item) => (
          <Link
            key={item.href}
            href={item.href}
            className={cn(
              "flex h-11 items-center rule-top-hairline border-t-rule-faint px-page-inset text-ink transition-colors hover:text-accent",
              navType,
              editorialFocusRing
            )}
          >
            {item.label}
          </Link>
        ))}

        <button
          type="button"
          onClick={handleSignOut}
          disabled={signingOut}
          aria-busy={signingOut}
          className={cn(
            "mx-page-inset mt-snug flex h-11 items-center justify-center px-comfortable",
            navType,
            solidControl
          )}
        >
          {signingOut ? "Signing out" : "Sign out"}
        </button>
      </div>
    );
  }

  return (
    <div ref={containerRef} className="relative flex h-full shrink-0 items-stretch">
      <button
        ref={buttonRef}
        type="button"
        aria-expanded={open}
        aria-controls={menuId}
        onClick={() => setOpen((v) => !v)}
        title={identity}
        className={cn(
          "flex h-full shrink-0 items-center gap-1.5 rule-left-hairline border-l-rule-faint px-comfortable text-ink transition-colors hover:text-accent",
          navType,
          editorialFocusRing
        )}
      >
        <span className="max-w-[14ch] truncate">{identity}</span>
        <ChevronDown
          className={cn("h-3.5 w-3.5 shrink-0 transition-transform", open && "rotate-180")}
          aria-hidden="true"
        />
      </button>

      <div
        id={menuId}
        hidden={!open}
        className="absolute top-full right-0 z-50 min-w-[14.5rem] rule-all-hairline border-rule bg-paper shadow-lg"
      >
        <ul className="flex flex-col py-1">
          {accountLinks.map((item) => {
            const active = isActiveRoute(pathname, item.href);
            return (
              <li key={item.href}>
                <Link
                  href={item.href}
                  aria-current={active ? "page" : undefined}
                  onClick={() => setOpen(false)}
                  className={cn(
                    "flex min-h-10 items-center justify-between px-comfortable py-2 transition-colors hover:bg-rule-faint/20",
                    navType,
                    active ? "text-ink" : "text-ink-muted hover:text-ink",
                    editorialFocusRing
                  )}
                >
                  <span>{item.label}</span>
                  {active && <span aria-hidden className="h-1.5 w-4 bg-accent" />}
                </Link>
              </li>
            );
          })}
        </ul>
        <div className="rule-top-hairline border-t-rule-faint p-2">
          <button
            type="button"
            onClick={handleSignOut}
            disabled={signingOut}
            aria-busy={signingOut}
            className={cn(
              "flex h-10 w-full items-center justify-center px-comfortable",
              navType,
              solidControl
            )}
          >
            {signingOut ? "Signing out" : "Sign out"}
          </button>
        </div>
      </div>
    </div>
  );
}

function AccountArea({
  pathname,
  roleItems,
  compact,
}: {
  pathname: string;
  roleItems: readonly NavigationItem[];
  compact?: boolean;
}) {
  const { data: session, status } = useSession();

  if (status === "loading") {
    return (
      <div
        role="status"
        className={cn(
          "flex shrink-0 items-center",
          compact ? "px-page-inset" : "mr-page-inset ml-comfortable"
        )}
      >
        <span
          aria-hidden
          className={cn("bg-rule-faint", compact ? "h-11 w-full" : "h-6 w-24")}
        />
        <span className="sr-only">Checking your session</span>
      </div>
    );
  }

  if (status !== "authenticated" || !session?.user) {
    return <SignedOutActions compact={compact} />;
  }

  return (
    <SignedInActions
      identity={session.user.name ?? session.user.email ?? "Signed in"}
      roleItems={roleItems}
      pathname={pathname}
      compact={compact}
    />
  );
}

/**
 * Global navigation. ApplicationShell decides which routes mount it; see
 * src/components/layout/AGENTS.md.
 */
export default function TopBar() {
  const pathname = usePathname();
  const { data: session } = useSession();
  const [menuOpen, setMenuOpen] = useState(false);
  const headerRef = useRef<HTMLElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const menuId = useId();

  const role = (session?.user as { platformRole?: string } | undefined)?.platformRole;
  const roleItems: NavigationItem[] = [
    ...(role && MODERATION_ROLES.includes(role) ? [MODERATION_NAV_ITEM] : []),
    ...(role === "admin" ? [AFFILIATE_REVIEW_NAV_ITEM] : []),
    ...(role === "affiliate" ? [AFFILIATE_INVITE_NAV_ITEM] : []),
  ];

  const compactNavItems: NavigationItem[] = [
    ...PRIMARY_NAVIGATION_ITEMS,
    ...LEARN_NAVIGATION_ITEMS,
  ];

  const closeMenu = useCallback(() => setMenuOpen(false), []);

  useEffect(() => {
    closeMenu();
  }, [pathname, closeMenu]);

  useEffect(() => {
    if (!menuOpen) return;

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      setMenuOpen(false);
      toggleRef.current?.focus();
    }

    function handlePointerDown(event: PointerEvent) {
      const target = event.target;
      if (target instanceof Node && headerRef.current?.contains(target)) return;
      setMenuOpen(false);
    }

    function handleFocusIn(event: FocusEvent) {
      const target = event.target;
      if (target instanceof Node && headerRef.current?.contains(target)) return;
      setMenuOpen(false);
    }

    document.addEventListener("keydown", handleKeyDown);
    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("focusin", handleFocusIn);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("focusin", handleFocusIn);
    };
  }, [menuOpen]);

  return (
    <header
      ref={headerRef}
      className="relative z-40 flex h-(--application-top-bar-height) items-stretch justify-between rule-bottom-heavy border-b-rule bg-paper"
    >
      <div className="flex min-w-0 items-stretch">
        <Wordmark />
        <DesktopNavigation pathname={pathname} />
      </div>

      <div className="hidden shrink-0 items-stretch md:flex">
        <HelpNavButton />
        <AccountArea pathname={pathname} roleItems={roleItems} />
      </div>

      <button
        ref={toggleRef}
        type="button"
        aria-expanded={menuOpen}
        aria-controls={menuId}
        onClick={() => setMenuOpen((open) => !open)}
        className={cn(
          "flex shrink-0 items-center rule-left-hairline border-l-rule-faint px-page-inset text-ink transition-colors hover:text-accent md:hidden",
          navType,
          editorialFocusRing
        )}
      >
        {menuOpen ? "Close" : "Menu"}
      </button>

      <div
        id={menuId}
        hidden={!menuOpen}
        className="absolute inset-x-0 top-full max-h-[calc(100dvh-var(--application-top-bar-height))] overflow-y-auto rule-bottom-massive border-b-rule bg-paper md:hidden"
      >
        <nav aria-label="Primary, compact" className="flex flex-col">
          {compactNavItems.map((item) => {
            const active = isActiveRoute(pathname, item.href);
            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "flex min-h-11 items-center justify-between rule-top-hairline border-t-rule-faint px-page-inset py-comfortable transition-colors",
                  navType,
                  active ? "text-ink" : "text-ink-muted hover:text-ink",
                  editorialFocusRing
                )}
              >
                {item.label}
                {active && (
                  <span aria-hidden className="h-tight w-roomy bg-accent" />
                )}
              </Link>
            );
          })}
          <GuestPlanNav compact />
          <HelpNavButton compact onOpen={closeMenu} />
        </nav>

        <div className="rule-top-medium border-t-rule py-comfortable">
          <AccountArea pathname={pathname} roleItems={roleItems} compact />
        </div>
      </div>
    </header>
  );
}
