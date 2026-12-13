// Error reporting of the analytics module (ADR-0001 D4, D5; contract block
// `error_reporting`; standards S6).
//
// An analytics failure never reaches the page and is never dropped silently. It
// goes to Sentry (the errors-only SDK loaded by Sentry.astro exposes
// `window.Sentry`) as ONE constant message with tags built from the closed lists
// below, and nothing else: no exception object, no error text, no `extra`, no
// `contexts`.
//
// Why so strict: an error message is free text. An SDK message can hold a URL or
// a value of the page, and Sentry is a second system that would then store it.
// Free text cannot be made safe by pattern (R-o), so this file has NO parameter
// that accepts an exception, a message or a string. A caught value is classified
// here into a code; the only thing read from it is an error class name that is on
// a closed list.
//
// Reports are de-duplicated by (op, code, detail) per page load and capped.
import { cataloguedEventNames, eventDef, propSpec, sdkPropertyKeys } from "./catalogue";

/**
 * The analytics operations that can fail (contract `error_reporting.ops`). The
 * list is the contract's, shared by the three repos, so it also names operations
 * this site does not have.
 */
export const ANALYTICS_OPS = [
  "config",
  "init",
  "register",
  "identify",
  "reset",
  "capture",
  "capture_exception",
  "screen",
  "before_send",
  "schema_violation",
  "storage",
  "campaign",
  "standard_props",
  "coach_links_read",
  "coach_links_report",
  "coach_link_read",
] as const;
export type AnalyticsOp = (typeof ANALYTICS_OPS)[number];

/** The closed list of failure codes (contract `error_reporting.codes`, the same list in the three repos). */
export const ANALYTICS_CODES = [
  "sdk_threw",
  "sdk_rejected",
  "capture_not_accepted",
  "sdk_rate_limited",
  "config_host_missing",
  "unknown_event",
  "unknown_property",
  "invalid_value",
  "guard_failed",
  "storage_unavailable",
  "storage_read_failed",
  "storage_write_failed",
  "storage_corrupt",
  "db_error",
  "invalid_row",
  "invalid_cursor",
  "not_identified",
  "channel_unknown",
  "version_unknown",
  "release_unknown",
  "crypto_unavailable",
  "report_cap_reached",
  "unknown",
] as const;
export type AnalyticsCode = (typeof ANALYTICS_CODES)[number];

/** Error class names that may be named in a detail (contract `error_reporting.error_names`). */
export const ERROR_NAMES = [
  "TypeError",
  "RangeError",
  "SyntaxError",
  "QuotaExceededError",
  "SecurityError",
  "NotAllowedError",
  "AbortError",
  "InvalidStateError",
  "DataCloneError",
] as const;

/** The constant Sentry message, and the constant `area` tag. */
export const REPORT_MESSAGE = "analytics_failure";
export const REPORT_AREA = "analytics";
/** At most this many reports per page load; the cap itself is reported once. */
export const MAX_REPORTS_PER_RUN = 20;

const DETAIL_PREFIX_ERROR = "err_";

interface ReportContext {
  tags: Record<string, string>;
  fingerprint: string[];
}

/** The one function of the Sentry browser SDK this module calls. */
interface SentryLike {
  captureMessage(message: string, context: ReportContext): unknown;
}

declare global {
  interface Window {
    Sentry?: SentryLike;
  }
}

declare const detailBrand: unique symbol;
/**
 * The optional third argument of a report. It can only be made by the four
 * functions below, each of which returns a member of a closed list. A plain
 * string is not assignable to it. (The contract lists five detail forms. The
 * fourth, a database error code, has no producer here: the site has no database.)
 */
export type AnalyticsDetail = string & { readonly [detailBrand]: true };

const asDetail = (value: string): AnalyticsDetail => value as AnalyticsDetail;

/** Detail form 1: an event name of the catalogue. Anything else gives no detail. */
export function eventDetail(event: unknown): AnalyticsDetail | undefined {
  return typeof event === "string" && cataloguedEventNames().includes(event) ? asDetail(event) : undefined;
}

/** Detail form 2: `<event>.<property>`, both from the catalogue. */
export function propertyDetail(event: unknown, property: unknown): AnalyticsDetail | undefined {
  if (typeof event !== "string" || typeof property !== "string") return undefined;
  const def = eventDef(event);
  if (!def || propSpec(def, property) === undefined) return undefined;
  return asDetail(`${event}.${property}`);
}

/** Detail form 3: a key of the SDK allow-list (`distinct_id`, `timestamp`, `token`, ...). */
export function sdkKeyDetail(key: unknown): AnalyticsDetail | undefined {
  return typeof key === "string" && sdkPropertyKeys().includes(key) ? asDetail(key) : undefined;
}

/** Detail form 5: `err_<name>`, only for an error class name on the closed list. */
export function errorNameDetail(error: unknown): AnalyticsDetail | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  let name: unknown;
  try {
    name = (error as { name?: unknown }).name;
  } catch {
    return undefined;
  }
  const listed = ERROR_NAMES.find((n) => n === name);
  return listed ? asDetail(`${DETAIL_PREFIX_ERROR}${listed.toLowerCase()}`) : undefined;
}

/** True when `detail` is one of the forms above. Run again at the sink (defence in depth). */
function isDetailForm(detail: string): boolean {
  if (cataloguedEventNames().includes(detail) || sdkPropertyKeys().includes(detail)) return true;
  if (detail.startsWith(DETAIL_PREFIX_ERROR)) {
    return ERROR_NAMES.some((n) => n.toLowerCase() === detail.slice(DETAIL_PREFIX_ERROR.length));
  }
  const dot = detail.indexOf(".");
  return dot > 0 && propertyDetail(detail.slice(0, dot), detail.slice(dot + 1)) === detail;
}

const reported = new Set<string>();
let capReported = false;

function send(op: AnalyticsOp, code: AnalyticsCode, detail: string | undefined): void {
  try {
    const sentry = typeof window === "undefined" ? undefined : window.Sentry;
    // Sentry is absent when its CDN script was blocked (ad blocker, offline).
    // The page must keep working, and there is no other sink to report to.
    sentry?.captureMessage(REPORT_MESSAGE, {
      tags: {
        area: REPORT_AREA,
        analytics_op: op,
        analytics_code: code,
        ...(detail === undefined ? {} : { analytics_detail: detail }),
      },
      fingerprint: [REPORT_MESSAGE, op, code, ...(detail === undefined ? [] : [detail])],
    });
  } catch {
    // Sentry itself failed. There is no further sink, and reporting must not
    // break the page either, so this is the one place a failure stops.
  }
}

/**
 * Report an analytics failure. Never throws. Every argument is a member of a
 * closed list: there is no way to pass an exception, a message or a string.
 */
export function reportAnalyticsError(op: AnalyticsOp, code: AnalyticsCode, detail?: AnalyticsDetail): void {
  // Types are erased at runtime; a value that is not on a list is not sent.
  if (!ANALYTICS_OPS.includes(op) || !ANALYTICS_CODES.includes(code)) return;
  const safeDetail = typeof detail === "string" && isDetailForm(detail) ? detail : undefined;
  const key = `${op}|${code}|${safeDetail ?? ""}`;
  if (reported.has(key)) return;
  if (reported.size >= MAX_REPORTS_PER_RUN) {
    if (!capReported) {
      capReported = true;
      send(op, "report_cap_reached", undefined);
    }
    return;
  }
  reported.add(key);
  send(op, code, safeDetail);
}

interface Thenable {
  then: (onFulfilled: undefined, onRejected: () => void) => unknown;
}

function isThenable(value: unknown): value is Thenable {
  return typeof value === "object" && value !== null && typeof (value as { then?: unknown }).then === "function";
}

/** The outcome of a step run through `callSdk` or `runSafely`. */
export type SdkCallResult<T> = { ok: true; value: T } | { ok: false };

/**
 * Run an analytics SDK call so that a failure is reported, never propagated
 * (ADR D5). A synchronous throw is `sdk_threw`; when the call returns a
 * thenable, a rejection is handled and reported as `sdk_rejected`.
 */
export function callSdk<T>(op: AnalyticsOp, fn: () => T): SdkCallResult<T> {
  try {
    const value = fn();
    if (isThenable(value)) value.then(undefined, () => reportAnalyticsError(op, "sdk_rejected"));
    return { ok: true, value };
  } catch (error) {
    reportAnalyticsError(op, "sdk_threw", errorNameDetail(error));
    return { ok: false };
  }
}

/**
 * Run a step of this module that is not an SDK call (for example tagging the
 * coach-app links) so that a failure is reported, never propagated. The failure
 * is not classified further: the code is `unknown`, with no detail.
 */
export function runSafely<T>(op: AnalyticsOp, fn: () => T): SdkCallResult<T> {
  try {
    return { ok: true, value: fn() };
  } catch {
    reportAnalyticsError(op, "unknown");
    return { ok: false };
  }
}

/** Test seam: forget what was already reported. */
export function resetReportedAnalyticsErrors(): void {
  reported.clear();
  capReported = false;
}
