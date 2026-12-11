// Typed event catalogue for the landing site (standards S2/S3/S8).
// Canonical spec: deliverables/q1-growth/event-taxonomy.md (E1, E3).
// Names are snake_case `<object>_<past_tense_verb>`, except PostHog's own
// `$pageview`. Every property is an enum, a templated route, a domain or a
// validated campaign slug. Never a name, e-mail, free text or concrete URL.

export const EVENTS = {
  pageview: "$pageview",
  cta_clicked: "cta_clicked",
} as const;

export type LandingEvent = (typeof EVENTS)[keyof typeof EVENTS];

export type Lang = "en" | "ar";

/** Every clickable call to action, by stable id (taxonomy E3). */
export const CTA_IDS = [
  "header_start",
  "header_pricing",
  "hero_start",
  "hero_pricing",
  "coaches_open_studio",
  "pricing_tier_1",
  "pricing_tier_2",
  "pricing_tier_3",
  "footer_coach_app",
  "clients_app_store",
  "lang_toggle",
] as const;
export type CtaId = (typeof CTA_IDS)[number];

export const CTA_DESTINATIONS = [
  "coach_app",
  "app_store",
  "pricing_anchor",
  "lang",
] as const;
export type CtaDestination = (typeof CTA_DESTINATIONS)[number];

/** Campaign tags, present only when they passed validation. */
export interface CampaignProps {
  utm_source?: string;
  utm_medium?: string;
  utm_campaign?: string;
}

/** Super properties registered on every event (taxonomy §1). */
export interface StandardProps {
  platform: "landing";
  app_version: string;
  is_internal: boolean;
  app_language: Lang;
}

export interface EventProps {
  [EVENTS.pageview]: CampaignProps & {
    route: string;
    lang: Lang;
    referrer_domain: string;
  };
  [EVENTS.cta_clicked]: {
    cta_id: CtaId;
    destination: CtaDestination;
    lang: Lang;
  };
}

/**
 * Transport keys posthog-js itself adds to every event. Without them PostHog
 * rejects the event, so the sanitiser must let them through. `distinct_id` is an
 * anonymous random id that lives in memory only (persistence 'memory').
 */
export const TRANSPORT_PROPERTY_KEYS: readonly string[] = ["token", "distinct_id"];

/** The only property keys the landing site may send (privacy allow-list). */
export const ALLOWED_PROPERTY_KEYS: readonly string[] = [
  // standard
  "platform",
  "app_version",
  "is_internal",
  "app_language",
  // E1
  "route",
  "lang",
  "referrer_domain",
  "utm_source",
  "utm_medium",
  "utm_campaign",
  // E3
  "cta_id",
  "destination",
];
