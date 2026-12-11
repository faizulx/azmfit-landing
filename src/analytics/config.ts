// Single source of truth for the landing site's analytics configuration and
// outbound links (standards S1/S2). Nothing here is secret:
//   - POSTHOG_PROJECT_KEY is PostHog's public, write-only ingest key (the same
//     class of value as the Sentry DSN); it can be overridden at build time with
//     PUBLIC_POSTHOG_KEY.
//   - Every analytics decision (cookieless, no replay, no autocapture) is made in
//     `client.ts` from the constants below, not scattered across components.

/** EU ingestion host of PostHog project 192350. */
export const POSTHOG_HOST = "https://eu.i.posthog.com";

/** Public project key. Override with PUBLIC_POSTHOG_KEY at build time. */
export const POSTHOG_PROJECT_KEY: string =
  import.meta.env.PUBLIC_POSTHOG_KEY ?? "phc_A3UPgt442hGKuCvkSRkABvMneYAZC3QUDVHgeC6gyBfG";

/** Hosts that count as production. Everything else is tagged is_internal=true. */
export const PRODUCTION_HOSTS: readonly string[] = ["azmfit.co", "www.azmfit.co"];

/** Live Coach Studio web app (the product being sold). */
export const COACH_APP_URL = "https://app.azmfit.co";

/** Live iOS listing for the client app. */
export const APP_STORE_URL =
  "https://apps.apple.com/sa/app/azmfit-coach-tracker/id6762570665";

/** Campaign tags that may travel from the landing page to the coach signup. */
export const CAMPAIGN_KEYS = ["utm_source", "utm_medium", "utm_campaign"] as const;

/** Values for campaign tags / cta ids: lowercase slug, 1-40 chars (taxonomy §2). */
export const CAMPAIGN_VALUE_PATTERN = /^[a-z0-9_-]{1,40}$/;

/** Defaults appended to links into the coach app (taxonomy §9.3). */
export const DEFAULT_UTM_SOURCE = "landing";
export const DEFAULT_UTM_MEDIUM = "site";
