// Failure isolation for landing analytics (ADR-0001, standards S6): an analytics
// error never reaches the page, and it is not dropped silently either. It goes to
// Sentry (the errors-only SDK loaded by Sentry.astro exposes `window.Sentry`),
// tagged, once per operation per page load.
//
// Privacy: only the operation name and the error are sent. No event properties.

/** The analytics operations that can fail. Used as the Sentry tag value. */
export type AnalyticsOp = "config" | "init" | "capture" | "before_send" | "schema_violation";

interface SentryLike {
  captureException(error: unknown, context?: { tags: Record<string, string> }): unknown;
}

declare global {
  interface Window {
    Sentry?: SentryLike;
  }
}

const reported = new Set<string>();

/**
 * Report an analytics failure to Sentry. Never throws. `detail` distinguishes
 * failures of the same operation (an event name or a property key, never a value).
 */
export function reportAnalyticsError(op: AnalyticsOp, error: unknown, detail?: string): void {
  const key = detail ? `${op}:${detail}` : op;
  if (reported.has(key)) return;
  reported.add(key);
  try {
    const sentry = typeof window === "undefined" ? undefined : window.Sentry;
    // Sentry is absent when its CDN script was blocked (ad blocker, offline).
    // The page must keep working, and there is no other sink to report to.
    sentry?.captureException(error instanceof Error ? error : new Error(String(error)), {
      tags: { area: "analytics", analytics_op: op, ...(detail ? { analytics_detail: detail } : {}) },
    });
  } catch {
    // Sentry itself failed. Reporting must not break the page, so the error stops here.
  }
}

/** Run an analytics SDK call so that a throw is reported, never propagated. */
export function safely(op: AnalyticsOp, fn: () => void, detail?: string): void {
  try {
    fn();
  } catch (error) {
    reportAnalyticsError(op, error, detail);
  }
}

/** Test seam: forget what was already reported. */
export function resetReportedAnalyticsErrors(): void {
  reported.clear();
}
