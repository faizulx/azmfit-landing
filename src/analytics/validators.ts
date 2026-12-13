// Value validators of the landing site's analytics (ADR-0001 D3, D7; contract
// `value_specs` and `sdk_properties.value_specs`).
//
// One function per kind of value. A value either passes as it is or is rejected
// whole: nothing here trims, lower-cases, shortens or repairs (R-s, R-e). Pure
// functions with no SDK import. `contract.test.ts` compares each pattern with
// the text of the vendored contract and runs the contract's vectors.
import type { PropSpec, SdkValueSpec } from "./catalogue";
import { isRouteTemplate } from "./routes";

/** The strict patterns. Each is anchored at both ends. */
export const PATTERNS = {
  /** Canonical lower-case UUID. */
  uuid: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
  semver: /^[0-9]+\.[0-9]+\.[0-9]+$/,
  /** Host name with an optional port. */
  host: /^[a-z0-9.-]{1,253}(:[0-9]{1,5})?$/,
  /** Host name only. */
  domain: /^[a-z0-9.-]{1,253}$/,
  sdk_label: /^[A-Za-z0-9 ._-]{1,40}$/,
  version_label: /^[0-9._]{1,20}$/,
  /** The one campaign rule of this repo (contract `campaign_tag_vectors`). */
  campaign_tag: /^[a-z0-9_-]{1,40}$/,
  web_app_version_sha: /^[0-9a-f]{7}$/,
} as const;

/** `app_version` when the build has no commit SHA (contract `web_app_version`). */
export const UNKNOWN_VERSION = "dev";
/** The referrer value the SDK writes when there is none. */
export const DIRECT_REFERRER = "$direct";
/** `referrer_domain` when there is no referrer. */
export const DIRECT_DOMAIN = "direct";
export const INTEGER_MAX = 100_000;

const isString = (value: unknown): value is string => typeof value === "string";

export function isUuid(value: unknown): value is string {
  return isString(value) && PATTERNS.uuid.test(value);
}

/** A campaign tag exactly as received, or not a tag at all. */
export function isCampaignTag(value: unknown): value is string {
  return isString(value) && PATTERNS.campaign_tag.test(value);
}

/** A host name (no port, no scheme, no path). */
export function isDomain(value: unknown): value is string {
  return isString(value) && PATTERNS.domain.test(value);
}

export function isWebAppVersion(value: unknown): value is string {
  return isString(value) && (value === UNKNOWN_VERSION || PATTERNS.web_app_version_sha.test(value));
}

/** A `Date` object with a finite time value. A string, a number or an invalid date fails. */
export function isValidDate(value: unknown): value is Date {
  return Object.prototype.toString.call(value) === "[object Date]" && Number.isFinite((value as Date).getTime());
}

/** True when `value` satisfies an event property spec of the catalogue. */
export function matchesSpec(spec: PropSpec, value: unknown): boolean {
  if (typeof spec !== "string") return isString(value) && spec.includes(value);
  switch (spec) {
    case "boolean":
      return typeof value === "boolean";
    case "integer":
      return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= INTEGER_MAX;
    case "campaign_tag":
      return isCampaignTag(value);
    case "route":
      return isRouteTemplate(value);
    case "domain":
      return value === DIRECT_DOMAIN || isDomain(value);
  }
}

/** The scalar specs of SDK-added keys (everything except the URL the guard builds itself). */
export type ScalarSdkSpec = Exclude<SdkValueSpec, "templated_url">;

/**
 * True when `value` satisfies the spec of an SDK-added key. `projectKey` is the
 * key the bundle was configured with (spec `project_key`).
 */
export function passesSdkSpec(spec: ScalarSdkSpec, value: unknown, projectKey: string): boolean {
  if (typeof spec !== "string") return isString(value) && spec.includes(value);
  switch (spec) {
    case "boolean":
      return typeof value === "boolean";
    case "semver":
      return isString(value) && PATTERNS.semver.test(value);
    case "uuid":
      return isUuid(value);
    case "route":
      return isRouteTemplate(value);
    case "host":
      return isString(value) && PATTERNS.host.test(value);
    case "origin_or_direct":
      return isString(value) && originOrDirect(value) === value;
    case "domain_or_direct":
      return value === DIRECT_REFERRER || isDomain(value);
    case "sdk_label":
      return isString(value) && PATTERNS.sdk_label.test(value);
    case "version_label":
      return isString(value) && PATTERNS.version_label.test(value);
    case "number_or_null":
      return value === null || (typeof value === "number" && Number.isFinite(value));
    case "project_key":
      return isString(value) && value !== "" && value === projectKey;
  }
}

/**
 * A referrer reduced to its origin (scheme, host and port), or `$direct`.
 * Anything that is not an http(s) URL gives undefined: the key is then left out.
 */
export function originOrDirect(value: unknown): string | undefined {
  if (value === DIRECT_REFERRER) return DIRECT_REFERRER;
  if (!isString(value)) return undefined;
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
    return PATTERNS.host.test(url.host) ? url.origin : undefined;
  } catch {
    return undefined;
  }
}
