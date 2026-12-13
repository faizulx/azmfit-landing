// Configuration of the landing site's analytics (ADR-0001 D6, standards S1/S2).
// Nothing is inlined in code (outbound product links live in src/config/site.ts):
//
//   PUBLIC_POSTHOG_KEY   public ingest key, set at build time. Absent: analytics
//                        is a no-op (this is also the kill switch).
//   PUBLIC_POSTHOG_HOST  ingest host, set at build time. Required with the key.
//   SITE                 Astro's `site` (astro.config.mjs). Its host is the ONE
//                        host whose traffic counts as real. Every other host,
//                        `www.` included, is tagged is_internal=true (R-f).
// GitHub Actions passes the two PUBLIC_ values from repository variables
// (.github/workflows/deploy.yml). See README "Analytics" and `.env.example`.
//
// Astro replaces `import.meta.env.*` at build time, so each variable is read with
// its literal name below.

export interface AnalyticsConfig {
  /** PostHog public project key, or null when unset. */
  posthogKey: string | null;
  /** PostHog ingest host, or null when unset. */
  posthogHost: string | null;
  /** The canonical host of the site (the host of Astro's `site`), or null when `site` is unset or not a URL. */
  productionHost: string | null;
}

/**
 * The canonical host of a site URL, exactly as the URL names it. No variant is
 * derived from it: `www.` plus this host is a different host (R-f).
 */
export function canonicalHostOf(siteUrl: string | undefined): string | null {
  if (!siteUrl) return null;
  try {
    return new URL(siteUrl).hostname.toLowerCase() || null;
  } catch {
    return null;
  }
}

/** Read the configuration (at call time, so tests can vary it). */
export function readAnalyticsConfig(): AnalyticsConfig {
  return {
    posthogKey: import.meta.env.PUBLIC_POSTHOG_KEY || null,
    posthogHost: import.meta.env.PUBLIC_POSTHOG_HOST || null,
    productionHost: canonicalHostOf(import.meta.env.SITE),
  };
}
