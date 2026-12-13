// The ONE typed event catalogue of the landing site (ADR-0001 D1, D2, D3;
// standards S2/S3/S8). Canonical spec: the Q1 event taxonomy (E1, E3) and its
// machine-readable twin, the analytics contract, version 2.
//
// Two things are declared here, once, as data:
//   - the events our code captures: name -> { required, optional } property specs;
//   - the allow-list of what else may leave on an event: the transport keys, the
//     top-level keys and the `$` keys the SDK adds (contract `sdk_properties`).
// The property types (`EventProps`), the name constants (`EVENTS`) and the
// runtime allow-list of the event guard (./sanitize) are DERIVED from this file.
// `contract.test.ts` asserts that it equals the vendored contract
// (./taxonomy.contract.json).
//
// Privacy (D-20261211-3/4, R-o): every value spec is a closed list or a strict
// pattern. There is no spec for free text, so a name, an e-mail or a concrete
// URL cannot be declared here at all. The landing site never identifies anyone:
// there is no person property and no place for a person bag.

/** A property value spec of an event. An array is an enum of the listed strings. */
export type PropSpec = readonly string[] | "boolean" | "integer" | "campaign_tag" | "route" | "domain";

/** A value spec of a key the SDK adds (contract `sdk_properties.value_specs`). */
export type SdkValueSpec =
  | readonly string[]
  | "boolean"
  | "semver"
  | "uuid"
  | "templated_url"
  | "route"
  | "host"
  | "origin_or_direct"
  | "domain_or_direct"
  | "sdk_label"
  | "version_label"
  | "number_or_null"
  | "project_key";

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
export type CampaignKey = (typeof CAMPAIGN_KEYS)[number];

/** True for a campaign key (written by the guard from the page's query string, never by a caller). */
export function isCampaignKey(key: string): key is CampaignKey {
  return (CAMPAIGN_KEYS as readonly string[]).includes(key);
}

/** The query parameter that records which button led to the coach sign-up (contract `campaign_handoff.params`). */
export const LANDING_CTA_PARAM = "landing_cta";
/** Defaults of the link into the coach app (contract `campaign_handoff.defaults`). */
export const DEFAULT_UTM_SOURCE = "landing";
export const DEFAULT_UTM_MEDIUM = "site";

export const EVENT_SCHEMA = {
  /** E1. Once per page load. `route` is a member of the route table, never the concrete URL. */
  $pageview: {
    required: { route: "route", lang: LANGS, referrer_domain: "domain" },
    optional: CAMPAIGN,
  },
  /** E3. A click on any element with `data-cta`. */
  cta_clicked: {
    required: { cta_id: CTA_IDS, destination: CTA_DESTINATIONS, lang: LANGS },
  },
} as const satisfies Record<string, EventDef>;

/** Standard properties on every event the guard lets out (taxonomy §1). The guard writes them (./sanitize). */
export const STANDARD_PROPERTY_KEYS = ["platform", "app_version", "is_internal", "app_language"] as const;

/** The platform value of this repo (taxonomy §3). */
export const PLATFORM = "landing";

/** The four standard properties, held in memory for one page load and written on each event. */
export interface StandardProps {
  platform: typeof PLATFORM;
  app_version: string;
  is_internal: boolean;
  app_language: Lang;
}

// ---- What the SDK adds, and what of it may leave (contract `sdk_properties`) ----

/**
 * Transport and identity keys the SDK writes into the properties of every event.
 * Each is validated; an event on which one fails is not sent. `distinct_id` is an
 * anonymous random id that lives in memory for one page load.
 */
export const TRANSPORT_KEY_SPECS = {
  token: "project_key",
  distinct_id: "uuid",
} as const satisfies Record<string, SdkValueSpec>;

/** The only top-level keys of an outgoing event. There is no person bag on any landing event. */
export const TOP_LEVEL_KEYS = ["event", "properties", "timestamp", "uuid"] as const;

/**
 * The `$` keys that may leave, on every event, each only when its value passes
 * its spec (contract `sdk_properties.landing.all_events`). Every other `$` key
 * is dropped, whatever it holds.
 */
export const SDK_PROPERTY_SPECS = {
  $lib: ["web"],
  $lib_version: "semver",
  $process_person_profile: "boolean",
  $is_identified: "boolean",
  $session_id: "uuid",
  $current_url: "templated_url",
  $pathname: "route",
  $host: "host",
  $referrer: "origin_or_direct",
  $referring_domain: "domain_or_direct",
  $browser: "sdk_label",
  $browser_version: "number_or_null",
  $os: "sdk_label",
  $os_version: "version_label",
  $device_type: "sdk_label",
} as const satisfies Record<string, SdkValueSpec>;

/**
 * Events the SDK emits by itself that are dropped AND reported with the code on
 * the right. The landing site lets no SDK event out: only the two events above.
 */
export const SDK_EVENTS_DROPPED_AND_REPORTED = {
  $$client_ingestion_warning: "sdk_rate_limited",
} as const;

/** What a capture function returns (contract `capture_outcomes`, ADR D5). */
export const CAPTURE_OUTCOMES = ["accepted", "not_accepted", "failed", "disabled"] as const;
export type CaptureOutcome = (typeof CAPTURE_OUTCOMES)[number];

/** What a path that matches no route becomes (contract `route_placeholders.landing`). */
export const ROUTE_PLACEHOLDER = "/other";

// ---- Derived types -------------------------------------------------------------

type ValueOf<S> = S extends readonly (infer U)[]
  ? U
  : S extends "boolean"
    ? boolean
    : S extends "integer"
      ? number
      : string;

type RequiredProps<D extends EventDef> = { -readonly [K in keyof D["required"]]: ValueOf<D["required"][K]> };

export type LandingEvent = keyof typeof EVENT_SCHEMA;
/**
 * The caller-facing properties of an event: its required ones. The optional
 * properties of this catalogue are the campaign tags, and the guard writes those
 * itself from the page's query string (ADR D7), so no call site can pass one.
 */
export type EventProps = {
  [E in LandingEvent]: RequiredProps<(typeof EVENT_SCHEMA)[E]>;
};
/** The campaign tags of a page load: each key optional, each value a validated tag. */
export type CampaignProps = { -readonly [K in keyof typeof CAMPAIGN]?: string };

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

const own = (bag: object, key: string): boolean => Object.prototype.hasOwnProperty.call(bag, key);

/** The definition of a catalogued event, or undefined for anything else. */
export function eventDef(name: string): EventDef | undefined {
  return own(SCHEMAS, name) ? SCHEMAS[name] : undefined;
}

/** The spec of one declared property of an event, or undefined. */
export function propSpec(def: EventDef, key: string): PropSpec | undefined {
  if (own(def.required, key)) return def.required[key];
  if (def.optional && own(def.optional, key)) return def.optional[key];
  return undefined;
}

/** Every catalogued event name. */
export function cataloguedEventNames(): string[] {
  return Object.keys(SCHEMAS);
}

/** Every key of the SDK allow-list (used to validate the detail of an error report). */
export function sdkPropertyKeys(): string[] {
  return [...Object.keys(TRANSPORT_KEY_SPECS), ...Object.keys(SDK_PROPERTY_SPECS), ...TOP_LEVEL_KEYS];
}
