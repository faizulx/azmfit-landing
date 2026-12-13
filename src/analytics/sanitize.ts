// The event guard of the landing site's analytics, and the pure helpers around
// it (ADR-0001 D3, D6, D7; contract block `sdk_properties`).
//
// The guard is the function the SDK calls before it sends an event
// (`before_send`), so it sees every EVENT: ours and any the SDK emits by itself.
// It does not see other requests of the SDK; those are switched off by
// configuration (./sdkConfig, contract `sdk_config`).
//
// The guard BUILDS a new event from the allow-list in ./catalogue. It never
// edits the SDK's event in place and never copies a value it does not know:
//   - a key that is not named in the catalogue does not leave, whatever it holds;
//   - a named key leaves only when its value passes its spec (./validators);
//   - a nested value never leaves: there is no person bag on any landing event;
//   - page locations are rebuilt from the route table (./routes), not copied;
//   - the four standard properties are written here from what the running bundle
//     holds, and a value of the same name on the incoming event is ignored.
// What is not sent at all: an event that is not in the catalogue, the SDK's
// rate-limit warning, an event whose transport, identity or time field fails, an
// event with a failing required property, and any event on which this function
// throws. Each drop is reported with a closed-list code.
//
// Pure: no SDK import, no DOM, no storage, no network. Everything the guard
// needs from the page comes through `GuardContext`, so every rule is unit-tested.
import {
  CAMPAIGN_KEYS,
  DEFAULT_UTM_MEDIUM,
  DEFAULT_UTM_SOURCE,
  LANDING_CTA_PARAM,
  LANGS,
  SDK_EVENTS_DROPPED_AND_REPORTED,
  SDK_PROPERTY_SPECS,
  STANDARD_PROPERTY_KEYS,
  TRANSPORT_KEY_SPECS,
  eventDef,
  isCampaignKey,
  propSpec,
  type CampaignProps,
  type CtaId,
  type Lang,
  type StandardProps,
} from "./catalogue";
import { propertyDetail, sdkKeyDetail, type AnalyticsCode, type AnalyticsDetail } from "./report";
import { routeOf } from "./routes";
import {
  DIRECT_DOMAIN,
  UNKNOWN_VERSION,
  isCampaignTag,
  isDomain,
  isUuid,
  isValidDate,
  isWebAppVersion,
  matchesSpec,
  originOrDirect,
  passesSdkSpec,
} from "./validators";

type Bag = Record<string, unknown>;

// ---- Pure helpers of the page --------------------------------------------------

/** A campaign tag / cta id is used exactly as received when it is a short lower-case slug, else not at all. */
export function validSlug(value: string | null | undefined): string | undefined {
  return isCampaignTag(value) ? value : undefined;
}

/** Valid utm_source / utm_medium / utm_campaign from a query string. */
export function readCampaign(search: string): CampaignProps {
  const params = new URLSearchParams(search);
  const out: CampaignProps = {};
  for (const key of CAMPAIGN_KEYS) {
    const value = validSlug(params.get(key));
    if (value) out[key] = value;
  }
  return out;
}

/** Referrer reduced to its host name. Same-site, empty and unusable referrers are `direct`. */
export function referrerDomain(referrer: string, ownHost: string): string {
  if (!referrer) return DIRECT_DOMAIN;
  try {
    const host = new URL(referrer).hostname.toLowerCase();
    return host === ownHost.toLowerCase() || !isDomain(host) ? DIRECT_DOMAIN : host;
  } catch {
    return DIRECT_DOMAIN;
  }
}

/**
 * True only for the canonical host of the site (ADR D6, R-f). Every other host
 * is internal traffic: `www.` plus the host, a preview, localhost, and every
 * host when the canonical host is not known.
 */
export function isProductionHost(host: string, productionHost: string | null): boolean {
  return productionHost !== null && host.toLowerCase() === productionHost;
}

export function langOf(htmlLang: string | null | undefined): Lang {
  return LANGS.find((l) => l === htmlLang) ?? "en";
}

/**
 * `app_version` (contract `web_app_version`): the short commit SHA the build
 * was stamped with, or `dev`. A stamp that is not seven lower-case hexadecimal
 * characters is not a commit SHA and gives `dev` as well, so the result is
 * always inside the contract's value spec.
 */
export function appVersion(buildStamp: unknown): string {
  return isWebAppVersion(buildStamp) ? buildStamp : UNKNOWN_VERSION;
}

/**
 * Link into the coach app for a CTA. Incoming valid utm_* values are kept
 * (a campaign that sent the visitor here wins); the rest are defaulted.
 * `landing_cta` always records which button was used.
 */
export function coachAppHref(
  baseUrl: string,
  ctaId: CtaId,
  incomingSearch: string,
): string {
  const incoming = readCampaign(incomingSearch);
  const url = new URL(baseUrl);
  url.searchParams.set("utm_source", incoming.utm_source ?? DEFAULT_UTM_SOURCE);
  url.searchParams.set("utm_medium", incoming.utm_medium ?? DEFAULT_UTM_MEDIUM);
  url.searchParams.set("utm_campaign", incoming.utm_campaign ?? ctaId);
  url.searchParams.set(LANDING_CTA_PARAM, ctaId);
  return url.toString();
}

// ---- The event guard -----------------------------------------------------------

/** What the guard needs from the running page. Nothing here is read from the incoming event. */
export interface GuardContext {
  /** The project key the bundle was configured with. */
  projectKey: string;
  /** The four standard properties, from memory (never from storage, never registered). */
  standard: () => StandardProps;
  /** Where the page is. */
  location: () => { origin: string; pathname: string };
  /** The campaign tags of this page load, read from its query string (validated again in the guard). */
  campaign: () => CampaignProps;
  /** Report a drop with a closed-list code. */
  report: (code: AnalyticsCode, detail?: AnalyticsDetail) => void;
}

/** The event the guard builds. These four keys are the only top-level keys that leave. */
export interface OutgoingEvent {
  uuid: string;
  event: string;
  properties: Bag;
  timestamp: Date;
}

function isBag(value: unknown): value is Bag {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const own = (bag: object, key: string): boolean => Object.prototype.hasOwnProperty.call(bag, key);

const DROPPED_AND_REPORTED: Readonly<Record<string, AnalyticsCode>> = SDK_EVENTS_DROPPED_AND_REPORTED;

/**
 * Build the event that leaves, or null when nothing may leave. Never mutates
 * `raw`, never throws.
 */
export function buildOutgoingEvent(raw: unknown, ctx: GuardContext): OutgoingEvent | null {
  const drop = (code: AnalyticsCode, detail?: AnalyticsDetail): null => {
    ctx.report(code, detail);
    return null;
  };
  try {
    if (!isBag(raw) || typeof raw.event !== "string") return drop("unknown_event");
    const name = raw.event;
    if (own(DROPPED_AND_REPORTED, name)) return drop(DROPPED_AND_REPORTED[name]);
    const def = eventDef(name);
    if (!def) return drop("unknown_event");

    const incoming: Bag = isBag(raw.properties) ? raw.properties : {};

    // Transport, identity and time: each must pass, or the event is not sent.
    for (const [key, spec] of Object.entries(TRANSPORT_KEY_SPECS)) {
      if (!passesSdkSpec(spec, incoming[key], ctx.projectKey)) return drop("invalid_value", sdkKeyDetail(key));
    }
    if (!isUuid(raw.uuid)) return drop("invalid_value", sdkKeyDetail("uuid"));
    if (!isValidDate(raw.timestamp)) return drop("invalid_value", sdkKeyDetail("timestamp"));

    const properties: Bag = {};
    for (const key of Object.keys(TRANSPORT_KEY_SPECS)) properties[key] = incoming[key];

    // Standard properties: written from memory. A value of the same name on the
    // incoming event is ignored.
    const standard = ctx.standard();
    for (const key of STANDARD_PROPERTY_KEYS) properties[key] = standard[key];

    // `$` keys: exactly the listed ones, each only when it passes its spec.
    const location = ctx.location();
    const route = routeOf(location.pathname);
    const origin = originOrDirect(location.origin);
    for (const [key, spec] of Object.entries(SDK_PROPERTY_SPECS)) {
      if (spec === "templated_url") {
        if (origin !== undefined && origin === location.origin) properties[key] = `${origin}${route}`;
      } else if (key === "$pathname") {
        properties[key] = route;
      } else if (spec === "origin_or_direct") {
        const value = originOrDirect(incoming[key]);
        if (value !== undefined) properties[key] = value;
      } else if (own(incoming, key) && passesSdkSpec(spec, incoming[key], ctx.projectKey)) {
        properties[key] = incoming[key];
      }
    }

    // The event's own properties. A required one that fails stops the event, and
    // that is reported.
    for (const [key, spec] of Object.entries(def.required)) {
      if (!matchesSpec(spec, incoming[key])) return drop("invalid_value", propertyDetail(name, key));
      properties[key] = incoming[key];
    }
    // The optional properties of this catalogue are the campaign tags
    // (`contract.test.ts` fails if another kind is ever declared). They come from
    // the page's query string, validated again here. The SDK derives values of
    // the same names from the URL by itself and puts them on the incoming event
    // as they are; those are never used.
    const campaign: Readonly<Record<string, unknown>> = ctx.campaign();
    for (const key of Object.keys(def.optional ?? {})) {
      if (isCampaignKey(key) && isCampaignTag(campaign[key])) properties[key] = campaign[key];
    }

    // Top level: these four keys and nothing else. A person bag (`$set`,
    // `$set_once`), at the top level or in the properties, is not copied.
    return { uuid: raw.uuid, event: name, properties, timestamp: new Date(raw.timestamp.getTime()) };
  } catch {
    // Fail closed. The report runs in its own try: a report that throws must not
    // turn a dropped event into an exception inside the SDK's send path.
    try {
      ctx.report("guard_failed");
    } catch {
      // Nothing further to do; the event is still not sent.
    }
    return null;
  }
}

/**
 * The properties of a payload that the catalogue does not declare for `name`.
 * The seam calls this on what OUR code is about to capture, leaves those keys
 * out and reports `unknown_property`. (Values are validated by the guard.)
 */
export function undeclaredProps(name: string, props: Readonly<Record<string, unknown>>): string[] {
  const def = eventDef(name);
  return Object.keys(props).filter((key) => !def || isCampaignKey(key) || propSpec(def, key) === undefined);
}
