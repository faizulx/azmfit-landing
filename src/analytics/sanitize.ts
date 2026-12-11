// Pure helpers for landing analytics: validation, templating and scrubbing.
// No DOM, no posthog-js import, so every rule here is unit-testable in Node.

import {
  ALLOWED_PROPERTY_KEYS,
  TRANSPORT_PROPERTY_KEYS,
  type CampaignProps,
  type CtaId,
  type Lang,
} from "./events";
import {
  CAMPAIGN_KEYS,
  CAMPAIGN_VALUE_PATTERN,
  DEFAULT_UTM_MEDIUM,
  DEFAULT_UTM_SOURCE,
  PRODUCTION_HOSTS,
} from "./config";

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

export function isProductionHost(host: string): boolean {
  return PRODUCTION_HOSTS.includes(host.toLowerCase());
}

export function langOf(htmlLang: string | null | undefined): Lang {
  return htmlLang === "ar" ? "ar" : "en";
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
  url.searchParams.set("landing_cta", ctaId);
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

export type EventProperties = Record<string, unknown>;

/**
 * Keys removed outright: person property blobs, and the raw user-agent string
 * (parsed `$browser` / `$os` are enough and the raw string is a fingerprinting aid).
 */
const DROPPED_KEYS: readonly string[] = ["$set", "$set_once", "$raw_user_agent"];

/**
 * Final privacy gate, run on every outgoing event (posthog `before_send`):
 *  - non-`$` keys survive only if they are in the allow-list or are posthog
 *    transport keys (token, distinct_id) (drops gclid,
 *    fbclid, utm_content, utm_term and anything PostHog derives from the URL);
 *  - person property blobs ($set, $set_once) and $raw_user_agent are removed;
 *  - `$`-prefixed URL values lose their query string and hash;
 *  - `$referrer` is reduced to a bare origin.
 */
export function sanitizeProperties(props: EventProperties): EventProperties {
  const out: EventProperties = {};
  for (const [key, value] of Object.entries(props)) {
    if (DROPPED_KEYS.includes(key)) continue;
    if (!key.startsWith("$")) {
      if (ALLOWED_PROPERTY_KEYS.includes(key) || TRANSPORT_PROPERTY_KEYS.includes(key)) {
        out[key] = value;
      }
      continue;
    }
    if (typeof value === "string" && /^https?:\/\//.test(value)) {
      out[key] = key === "$referrer" || key === "$initial_referrer"
        ? originOnly(value)
        : stripQuery(value);
    } else {
      out[key] = value;
    }
  }
  return out;
}

function originOnly(value: string): string {
  try {
    return new URL(value).origin;
  } catch {
    return "";
  }
}
