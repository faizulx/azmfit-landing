// Public API of the landing analytics module (ADR-0001). Code outside
// `src/analytics/` imports from here and nowhere else in the folder.
//
//   catalogue.ts  the one typed event catalogue (names, property specs, types)
//   client.ts     the only file that talks to the PostHog SDK
//   sanitize.ts   the privacy guard that runs on every outgoing event
//   config.ts     configuration read from the build environment
//   report.ts     analytics failures go to Sentry, never to the page

export { initLandingAnalytics } from "./client";
export { CTA_DESTINATIONS, CTA_IDS, EVENTS } from "./catalogue";
export type { CtaDestination, CtaId, EventProps, LandingEvent } from "./catalogue";
