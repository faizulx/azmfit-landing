/// <reference types="astro/client" />
/// <reference path="../.astro/types.d.ts" />

interface ImportMetaEnv {
  /** Public PostHog project key (build time). Absent: analytics is a no-op. */
  readonly PUBLIC_POSTHOG_KEY?: string;
  /** PostHog ingest host (build time). Required together with the key. */
  readonly PUBLIC_POSTHOG_HOST?: string;
}
