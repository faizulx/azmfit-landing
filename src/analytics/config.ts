// Configuration of the landing site's analytics (ADR-0001, standards S1/S2).
// Nothing is inlined in code (outbound product links live in src/config/site.ts):
//
//   PUBLIC_POSTHOG_KEY   public ingest key, set at build time. Absent: analytics
//                        is a no-op (this is also the kill switch).
//   PUBLIC_POSTHOG_HOST  ingest host, set at build time. Required with the key.
//   SITE                 Astro's `site` (astro.config.mjs). Its host, with and
//                        without `www.`, is the production host; every other
//                        host is tagged is_internal=true.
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
  /** Hosts whose traffic counts as real (derived from Astro's `site`). */
  productionHosts: readonly string[];
}

/** The production host of a site URL, with and without `www.`. */
export function productionHostsOf(siteUrl: string | undefined): string[] {
  if (!siteUrl) return [];
  try {
    const host = new URL(siteUrl).hostname.toLowerCase();
    const bare = host.startsWith("www.") ? host.slice(4) : host;
    return [bare, `www.${bare}`];
  } catch {
    return [];
  }
}

/** Read the configuration (at call time, so tests can vary it). */
export function readAnalyticsConfig(): AnalyticsConfig {
  return {
    posthogKey: import.meta.env.PUBLIC_POSTHOG_KEY || null,
    posthogHost: import.meta.env.PUBLIC_POSTHOG_HOST || null,
    productionHosts: productionHostsOf(import.meta.env.SITE),
  };
}

/** Values for campaign tags / cta ids: lowercase slug, 1-40 chars (taxonomy §2). */
export const CAMPAIGN_VALUE_PATTERN = /^[a-z0-9_-]{1,40}$/;

/** Defaults appended to links into the coach app (taxonomy §9.3). */
export const DEFAULT_UTM_SOURCE = "landing";
export const DEFAULT_UTM_MEDIUM = "site";
