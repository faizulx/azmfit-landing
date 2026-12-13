// Public API of the landing analytics module (ADR-0001). Code outside
// `src/analytics/` imports from here and nowhere else in the folder.
//
//   catalogue.ts   the one typed event catalogue and the allow-list of what may leave
//   client.ts      the capture seam: the only file that talks to the PostHog SDK
//   sdkConfig.ts   the SDK options that keep the SDK to one endpoint
//   sanitize.ts    the event guard, which builds every outgoing event, and pure helpers
//   routes.ts      the route table, kept equal to the page tree by a test
//   validators.ts  one validator per kind of value
//   config.ts      configuration read from the build environment
//   report.ts      analytics failures go to Sentry as closed-list codes, never to the page

export { initLandingAnalytics } from "./client";
export { CTA_DESTINATIONS, CTA_IDS, EVENTS } from "./catalogue";
export type { CtaDestination, CtaId, EventProps, LandingEvent } from "./catalogue";
