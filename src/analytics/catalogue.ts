// The ONE typed event catalogue of the landing site (ADR-0001, standards S2/S3/S8).
// Canonical spec: deliverables/q1-growth/event-taxonomy.md (E1, E3).
//
// Each event is declared once, as data: name -> { required, optional } property
// specs. The property types (`EventProps`), the name constants (`EVENTS`) and the
// runtime allow-list of the privacy guard (./sanitize) are DERIVED from this
// file. `contract.test.ts` asserts it equals the vendored cross-repo contract
// (./taxonomy.contract.json).
//
// Privacy (D-20261211-3/4): a property is an enum, a route template, a host name
// or a validated campaign tag. There is no spec for free text, so a name, an
// e-mail or a concrete URL cannot be declared here at all.

/** A property value spec. An array is an enum of the listed strings. */
export type PropSpec = readonly string[] | "boolean" | "integer" | "campaign_tag" | "route" | "domain";

export interface EventDef {
  readonly required: Readonly<Record<string, PropSpec>>;
  readonly optional?: Readonly<Record<string, PropSpec>>;
}

export const LANGS = ["en", "ar"] as const;
export type Lang = (typeof LANGS)[number];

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

export const CTA_DESTINATIONS = ["coach_app", "app_store", "pricing_anchor", "lang"] as const;
export type CtaDestination = (typeof CTA_DESTINATIONS)[number];

/** Campaign tags that may travel from the landing page to the coach sign-up. */
const CAMPAIGN = {
  utm_source: "campaign_tag",
  utm_medium: "campaign_tag",
  utm_campaign: "campaign_tag",
} as const;
export const CAMPAIGN_KEYS = ["utm_source", "utm_medium", "utm_campaign"] as const satisfies readonly (keyof typeof CAMPAIGN)[];

export const EVENT_SCHEMA = {
  /** E1. Once per page load. `route` is a template, never the concrete URL. */
  $pageview: {
    required: { route: "route", lang: LANGS, referrer_domain: "domain" },
    optional: CAMPAIGN,
  },
  /** E3. A click on any element with `data-cta`. */
  cta_clicked: {
    required: { cta_id: CTA_IDS, destination: CTA_DESTINATIONS, lang: LANGS },
  },
} as const satisfies Record<string, EventDef>;

/** Standard properties on EVERY event (taxonomy §1); derived once in ./client. */
export const STANDARD_PROPERTY_KEYS = ["platform", "app_version", "is_internal", "app_language"] as const;

/** The platform value of this repo (taxonomy §3). */
export const PLATFORM = "landing";

/** Super properties registered on every event (taxonomy §1). */
export interface StandardProps {
  platform: typeof PLATFORM;
  app_version: string;
  is_internal: boolean;
  app_language: Lang;
}

/**
 * Transport keys posthog-js itself adds to every event. Without them PostHog
 * rejects the event, so the guard must let them through. `distinct_id` is an
 * anonymous random id that lives in memory only (persistence 'memory').
 */
export const TRANSPORT_PROPERTY_KEYS: readonly string[] = ["token", "distinct_id"];

// ---- Derived types -------------------------------------------------------------

type ValueOf<S> = S extends readonly (infer U)[]
  ? U
  : S extends "boolean"
    ? boolean
    : S extends "integer"
      ? number
      : string;

type RequiredProps<D extends EventDef> = { -readonly [K in keyof D["required"]]: ValueOf<D["required"][K]> };
type OptionalProps<D extends EventDef> = D extends { optional: infer O }
  ? { -readonly [K in keyof O]?: ValueOf<O[K]> }
  : unknown;

export type LandingEvent = keyof typeof EVENT_SCHEMA;
export type EventProps = {
  [E in LandingEvent]: RequiredProps<(typeof EVENT_SCHEMA)[E]> & OptionalProps<(typeof EVENT_SCHEMA)[E]>;
};
export type CampaignProps = OptionalProps<(typeof EVENT_SCHEMA)["$pageview"]>;

// ---- Derived constants ---------------------------------------------------------

function namesOf<T extends Record<string, EventDef>>(schema: T): { readonly [K in keyof T]: K } {
  const out: Record<string, string> = {};
  for (const name of Object.keys(schema)) out[name] = name;
  // The loop builds exactly `{ [K in keyof T]: K }`; TypeScript cannot follow a
  // keyed loop, so the shape is asserted once, here.
  return out as { readonly [K in keyof T]: K };
}

/** The ONE place an event name comes from: `EVENTS.cta_clicked`. */
export const EVENTS = namesOf(EVENT_SCHEMA);

const SCHEMAS: Readonly<Record<string, EventDef>> = EVENT_SCHEMA;

/** The definition of a catalogued event, or undefined for anything else. */
export function eventDef(name: string): EventDef | undefined {
  return Object.prototype.hasOwnProperty.call(SCHEMAS, name) ? SCHEMAS[name] : undefined;
}

/** The spec of one declared property of an event, or undefined. */
export function propSpec(def: EventDef, key: string): PropSpec | undefined {
  if (Object.prototype.hasOwnProperty.call(def.required, key)) return def.required[key];
  if (def.optional && Object.prototype.hasOwnProperty.call(def.optional, key)) return def.optional[key];
  return undefined;
}
