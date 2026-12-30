"use client";

import Link from "next/link";
import { editorialFocusRing } from "@/components/ui/editorial";
import { cn } from "@/lib/utils";

const FOOTER_LINKS = [
  { href: "/blog", label: "Blog" },
  { href: "/news", label: "News" },
  { href: "/site-types", label: "Site types" },
  { href: "/guides", label: "Guides" },
  { href: "/contact", label: "Contact" },
  { href: "/privacy", label: "Privacy" },
  { href: "/terms", label: "Terms" },
] as const;

function isCurrent(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`);
}

/**
 * Legal links bar. Height is `--application-site-footer-height` so the shell
 * can keep the map above it.
 */
export function SiteFooter({ pathname }: { pathname: string }) {
  return (
    <footer className="fixed inset-x-0 bottom-0 z-40 flex h-(--application-site-footer-height) flex-col overflow-x-hidden rule-top-heavy border-t-rule bg-paper">
      <nav aria-label="Footer" className="flex h-full min-w-0 shrink-0 items-center justify-end overflow-x-auto scrollbar-hidden px-page-inset">
        {FOOTER_LINKS.map((item) => {
          const current = isCurrent(pathname, item.href);
          return (
            <Link
              key={item.href}
              href={item.href}
              aria-current={current ? "page" : undefined}
              className={cn(
                "flex h-full items-center px-snug font-editorial-label text-nav uppercase",
                current
                  ? "text-ink underline decoration-accent decoration-2 underline-offset-4"
                  : "text-ink-muted hover:text-ink",
                editorialFocusRing
              )}
            >
              {item.label}
            </Link>
          );
        })}
      </nav>
    </footer>
  );
}
