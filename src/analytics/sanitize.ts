// Pure helpers for landing analytics: validation, templating, and the privacy
// guard that runs on every outgoing event (ADR-0001, D-20261211-3/4).
// No DOM, no posthog-js import, so every rule here is unit-testable in Node; the
// real-SDK integration test proves the rules hold on what posthog-js sends.

import {
  CAMPAIGN_KEYS,
  LANGS,
  STANDARD_PROPERTY_KEYS,
  TRANSPORT_PROPERTY_KEYS,
  eventDef,
  propSpec,
  type CampaignProps,
  type CtaId,
  type Lang,
  type PropSpec,
} from "./catalogue";
import { CAMPAIGN_VALUE_PATTERN, DEFAULT_UTM_MEDIUM, DEFAULT_UTM_SOURCE } from "./config";

/** The query parameter that records which button led to the coach sign-up. */
const LANDING_CTA_PARAM = "landing_cta";

/** A campaign tag / cta id is kept only if it is a short lowercase slug. */
export function validSlug(value: string | null | undefined): string | undefined {
  return value != null && CAMPAIGN_VALUE_PATTERN.test(value) ? value : undefined;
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

/** `/en/privacy/` stays as is; anything that is not a plain path becomes `/other`. */
export function routeTemplate(pathname: string): string {
  return /^\/[a-z0-9/_-]*$/.test(pathname) ? pathname : "/other";
}

/** Referrer reduced to its host. Same-site and empty referrers are `direct`. */
export function referrerDomain(referrer: string, ownHost: string): string {
  if (!referrer) return "direct";
  try {
    const host = new URL(referrer).hostname.toLowerCase();
    return host === "" || host === ownHost.toLowerCase() ? "direct" : host;
  } catch {
    return "direct";
  }
}

/** True when `host` is one of the configured production hosts. */
export function isProductionHost(host: string, productionHosts: readonly string[]): boolean {
  return productionHosts.includes(host.toLowerCase());
}

export function langOf(htmlLang: string | null | undefined): Lang {
  return LANGS.find((l) => l === htmlLang) ?? "en";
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

/** Drop the query string and hash from a URL-looking string. */
export function stripQuery(value: string): string {
  try {
    const url = new URL(value);
    return `${url.origin}${url.pathname}`;
  } catch {
    return value;
  }
}

function originOnly(value: string): string {
  try {
    return new URL(value).origin;
  } catch {
    return "";
  }
}

/** True when `value` satisfies a catalogue value spec. */
export function matchesSpec(spec: PropSpec, value: unknown): boolean {
  if (typeof spec !== "string") return typeof value === "string" && spec.includes(value);
  switch (spec) {
    case "boolean":
      return typeof value === "boolean";
    case "integer":
      return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 100_000;
    case "campaign_tag":
      return typeof value === "string" && CAMPAIGN_VALUE_PATTERN.test(value);
    case "route":
      return typeof value === "string" && value.startsWith("/") && !/[?#]/.test(value);
    case "domain":
      return typeof value === "string" && (value === "direct" || /^[a-z0-9.-]{1,253}$/.test(value));
  }
}

/**
 * The properties of a payload that the catalogue does not allow on `name`: a key
 * the event does not declare, or a value outside the declared spec. The client
 * calls this on what OUR code is about to capture and reports them by name.
 */
export function catalogueViolations(name: string, props: Readonly<Record<string, unknown>>): string[] {
  const def = eventDef(name);
  return Object.keys(props).filter((key) => {
    const spec = def ? propSpec(def, key) : undefined;
    return spec === undefined || !matchesSpec(spec, props[key]);
  });
}

export type EventProperties = Record<string, unknown>;

/**
 * Keys removed outright: person property blobs (the landing site never
 * identifies anyone), and the raw user-agent string (parsed `$browser` / `$os`
 * are enough and the raw string is a fingerprinting aid).
 */
const DROPPED_KEYS: readonly string[] = ["$set", "$set_once", "$raw_user_agent"];

/**
 * The SDK keeps `$initial_*` and `$session_entry_*` copies of where a visit
 * started. Only the location ones may survive (scrubbed like every URL); the
 * rest are copies of campaign and click-id query parameters (`gclid`,
 * `gad_source`, whatever the SDK adds next) and are removed by this allow-list
 * rather than by naming each of them.
 */
const ENTRY_COPY = /^\$(initial|session_entry)_(.+)$/;
const ENTRY_COPIES_KEPT: readonly string[] = ["current_url", "url", "pathname", "referrer", "referring_domain", "host"];

/** Nested values are scrubbed down to this depth. */
const MAX_SCRUB_DEPTH = 6;

function scrubString(key: string, value: string): string {
  if (!/^https?:\/\//i.test(value)) {
    // A path keeps no query string or hash either.
    return value.startsWith("/") ? value.split("#")[0].split("?")[0] : value;
  }
  return /referrer$/i.test(key) ? originOnly(value) : stripQuery(value);
}

function scrubValue(key: string, value: unknown, depth: number): unknown {
  if (typeof value === "string") return scrubString(key, value);
  if (depth >= MAX_SCRUB_DEPTH) return value;
  if (Array.isArray(value)) return value.map((v) => scrubValue(key, v, depth + 1));
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, scrubValue(k, v, depth + 1)]));
  }
  return value;
}

/**
 * Final privacy guard, run on every outgoing event (posthog `before_send`):
 *  - a non-`$` property survives only when the catalogue declares it for this
 *    event and its value matches the declared spec, or it is a standard property
 *    or a posthog transport key (this removes `title`, `gclid`, `fbclid`,
 *    `utm_content` and anything else PostHog copies from the page or the URL);
 *  - person property blobs ($set, $set_once) and $raw_user_agent are removed;
 *  - `$initial_*` / `$session_entry_*` copies of query parameters are removed;
 *  - every URL value, whatever its key and however nested, loses its query
 *    string and hash, and a referrer is reduced to a bare origin.
 */
export function sanitizeProperties(name: string, props: EventProperties): EventProperties {
  const def = eventDef(name);
  const out: EventProperties = {};
  for (const [key, value] of Object.entries(props)) {
    if (DROPPED_KEYS.includes(key)) continue;
    if (!key.startsWith("$")) {
      const standard = (STANDARD_PROPERTY_KEYS as readonly string[]).includes(key) || TRANSPORT_PROPERTY_KEYS.includes(key);
      const spec = def ? propSpec(def, key) : undefined;
      if (standard || (spec !== undefined && matchesSpec(spec, value))) out[key] = value;
      continue;
    }
    const copy = ENTRY_COPY.exec(key);
    if (copy && !ENTRY_COPIES_KEPT.includes(copy[2])) continue;
    out[key] = scrubValue(key, value, 0);
  }
  return out;
}
