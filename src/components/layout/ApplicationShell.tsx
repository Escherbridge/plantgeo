"use client";

import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { HelpGuideDrawer } from "@/components/help/HelpGuideDrawer";
import { SiteFooter } from "@/components/layout/SiteFooter";
import TopBar from "@/components/layout/TopBar";
import { OnboardingTour } from "@/components/onboarding/OnboardingTour";

/** Route trees that stay frameless all the way down: auth, onboarding, embeds. */
const SUBTREES_WITHOUT_GLOBAL_NAVIGATION = [
  "/login",
  "/register",
  "/forgot-password",
  "/reset-password",
  "/verify-email",
  "/onboarding",
  "/invite",
  "/join",
  "/embed",
];

/** Single pages that ship their own chrome; their children still get the bar. */
const EXACT_ROUTES_WITHOUT_GLOBAL_NAVIGATION = ["/dashboard"];

function hasGlobalNavigation(pathname: string): boolean {
  if (EXACT_ROUTES_WITHOUT_GLOBAL_NAVIGATION.includes(pathname)) return false;
  return !SUBTREES_WITHOUT_GLOBAL_NAVIGATION.some(
    (route) => pathname === route || pathname.startsWith(`${route}/`)
  );
}

export function ApplicationShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();

  if (!hasGlobalNavigation(pathname)) {
    return <div className="application-shell-without-top-bar">{children}</div>;
  }

  return (
    <div className="application-shell-with-footer">
      <a
        href="#application-content"
        className="sr-only font-editorial-label text-label uppercase focus:not-sr-only focus:absolute focus:top-0 focus:left-0 focus:z-50 focus:bg-ink focus:px-comfortable focus:py-snug focus:text-paper"
      >
        Skip to content
      </a>
      <TopBar />
      <div id="application-content" className="application-shell-with-top-bar">
        {children}
      </div>
      <HelpGuideDrawer />
      <OnboardingTour />
      <SiteFooter pathname={pathname} />
    </div>
  );
}
