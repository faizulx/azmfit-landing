/// <reference types="astro/client" />
/// <reference path="../.astro/types.d.ts" />

interface ImportMetaEnv {
  /** Public PostHog project key override (build time). */
  readonly PUBLIC_POSTHOG_KEY?: string;
}
