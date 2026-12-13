// Checks a recorded request of the real SDK against the vendored contract
// (ADR-0001 D3): the closed request envelope and the closed event shape of the
// landing surface. Used by the tests that run the real posthog-js.
//
// It is a second implementation of the contract's rules, on purpose. It imports
// nothing from the analytics module: it does not call the guard, its validators
// or its route table, so a fault there is not hidden by the same fault here.
// Its inputs are the vendored contract (./taxonomy.contract.json), the page
// tree (src/pages) and the installed SDK's package.json.
//
// Which list a key is checked against (review note V2):
//   - what the SDK adds AFTER the guard has run is checked against the contract
//     block `request_envelope`: the URL query keys of the request and the numeric
//     `offset` at the top level of an event;
//   - every other key is checked against the list it belongs to: the top-level
//     keys, the transport keys, the standard properties, the `$` keys of this
//     surface and the properties the event declares for this surface.
//
// Every function returns the list of problems it found. An empty list means the
// request is inside the contract. Tests assert the list, so a failure names the
// key and the value.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import contract from "../taxonomy.contract.json";
import type { SentRequest } from "./sdkHarness";

const SURFACE = "landing";
const SDK = contract.sdk_properties;
const LANDING = SDK.landing;
const ENVELOPE = SDK.sdk_endpoints.request_envelope;
type Bag = Record<string, unknown>;
type Spec = string | readonly string[];
/** A spec as the contract writes it. A range object is used on other surfaces only; here it never passes. */
type AnySpec = Spec | { type: string; min: number; max: number };

/** The version of the installed SDK package, read from its package.json. */
export const INSTALLED_SDK_VERSION: string = (JSON.parse(readFileSync(join(process.cwd(), "node_modules/posthog-js/package.json"), "utf8")) as { version: string }).version;

const isBag = (value: unknown): value is Bag => typeof value === "object" && value !== null && !Array.isArray(value);
const isString = (value: unknown): value is string => typeof value === "string";
const own = (bag: object, key: string): boolean => Object.prototype.hasOwnProperty.call(bag, key);

/** The one anchored pattern a value spec of the contract states in its text (from `^` to the first `$`). Throws when the text states none. */
function patternIn(text: string): RegExp {
  const found = /\^.*?\$/.exec(text);
  if (!found) throw new Error(`envelope: the contract text states no pattern: ${text}`);
  return new RegExp(found[0]);
}
const PATTERN = {
  campaign_tag: patternIn(contract.value_specs.campaign_tag),
  web_app_version_sha: patternIn(contract.value_specs.web_app_version),
  semver: patternIn(SDK.value_specs.semver),
  uuid: patternIn(SDK.value_specs.uuid),
  host: patternIn(SDK.value_specs.host),
  sdk_label: patternIn(SDK.value_specs.sdk_label),
  version_label: patternIn(SDK.value_specs.version_label),
};
/** A host name without a port: the contract's host pattern minus its optional port. */
const HOST_NAME = /^[a-z0-9.-]{1,253}$/;
/** The plain decimal form of an integer (used for `retry_count`; `_` has its own lexical rule in the contract). */
const INTEGER_TEXT = /^(0|-?[1-9][0-9]*)$/;

/** The routes of the site, read from the page tree: every page is served as a directory (astro.config.mjs). */
function pageRoutes(dir = join(process.cwd(), "src/pages"), prefix = "/"): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...pageRoutes(full, `${prefix}${entry}/`));
    else if (entry === "index.astro") out.push(prefix);
    else if (entry.endsWith(".astro")) out.push(`${prefix}${entry.slice(0, -".astro".length)}/`);
  }
  return out;
}
export const ROUTES: readonly string[] = [...pageRoutes(), contract.route_placeholders.landing];

function isOrigin(value: string): boolean {
  try {
    const url = new URL(value);
    return (url.protocol === "https:" || url.protocol === "http:") && url.origin === value;
  } catch {
    return false;
  }
}

export interface CheckContext {
  /** The project key the page was configured with. */
  projectKey: string;
  /** The origin of the page (for `$current_url`). */
  pageOrigin: string;
}

/** Does `value` satisfy a named spec of the contract? Unknown spec names fail. */
function satisfies(spec: AnySpec, value: unknown, ctx: CheckContext): boolean {
  if (Array.isArray(spec)) return isString(value) && spec.includes(value);
  if (typeof spec !== "string") return false;
  switch (spec) {
    case "boolean":
      return typeof value === "boolean";
    case "campaign_tag":
      return isString(value) && PATTERN.campaign_tag.test(value);
    case "route":
      return isString(value) && ROUTES.includes(value);
    case "domain":
      return isString(value) && (value === "direct" || HOST_NAME.test(value));
    case "semver":
      return isString(value) && PATTERN.semver.test(value);
    case "uuid":
      return isString(value) && PATTERN.uuid.test(value);
    case "templated_url":
      return isString(value) && ROUTES.some((route) => value === `${ctx.pageOrigin}${route}`);
    case "host":
      return isString(value) && PATTERN.host.test(value);
    case "origin_or_direct":
      return isString(value) && (value === "$direct" || isOrigin(value));
    case "domain_or_direct":
      return isString(value) && (value === "$direct" || HOST_NAME.test(value));
    case "sdk_label":
      return isString(value) && PATTERN.sdk_label.test(value);
    case "version_label":
      return isString(value) && PATTERN.version_label.test(value);
    case "number_or_null":
      return value === null || (typeof value === "number" && Number.isFinite(value));
    case "project_key":
      return value === ctx.projectKey;
    case "web_app_version":
      return isString(value) && (value === "dev" || PATTERN.web_app_version_sha.test(value));
    default:
      return false;
  }
}

/** Is `value` a valid value of one of the four standard properties on this surface? */
function standardPropertyOk(key: string, value: unknown, ctx: CheckContext): boolean {
  switch (key) {
    case "platform":
      return value === SURFACE && contract.standard_properties.platform.includes(SURFACE);
    case "app_version":
      return satisfies(contract.app_version_by_surface[SURFACE], value, ctx);
    case "is_internal":
      return typeof value === "boolean";
    case "app_language":
      return satisfies(contract.standard_properties.app_language, value, ctx);
    default:
      return false;
  }
}

/** Problems of one decoded event of a request body. */
export function eventProblems(event: Bag, ctx: CheckContext): string[] {
  const out: string[] = [];
  const name = event.event;
  if (!isString(name)) return [`event name is ${JSON.stringify(name)}`];
  const events: Record<string, { id: string; landing?: { required: Record<string, AnySpec>; optional: Record<string, AnySpec> } } | undefined> = contract.events;
  const def = own(events, name) ? events[name]?.landing : undefined;
  const sdkEvents: readonly string[] = LANDING.sdk_events;
  if (!def && !sdkEvents.includes(name)) return [`${name}: not a landing event of the contract and not an SDK event on the list`];
  const at = (problem: string) => out.push(`${name}: ${problem}`);

  // Top level: the four keys of every event, and what the SDK adds after the guard (`offset`, from the envelope).
  // The contract places no person bag on any landing event, so `$set` and `$set_once` are not allowed anywhere.
  const topAllowed = [...Object.keys(SDK.top_level_keys.all_events), ...Object.keys(ENVELOPE.event_top_level)];
  for (const key of Object.keys(event)) if (!topAllowed.includes(key)) at(`top-level key ${key}`);
  if (!isString(event.uuid) || !PATTERN.uuid.test(event.uuid)) at(`uuid ${JSON.stringify(event.uuid)}`);
  if ("offset" in event) {
    if (typeof event.offset !== "number" || !Number.isFinite(event.offset) || event.offset < ENVELOPE.event_top_level.offset.min) at(`offset ${JSON.stringify(event.offset)}`);
  }
  if ("timestamp" in event) {
    if (!isString(event.timestamp) || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(event.timestamp)) at(`timestamp ${JSON.stringify(event.timestamp)}`);
  }
  if (!("offset" in event) && !("timestamp" in event)) at("neither timestamp nor offset");

  const props = event.properties;
  if (!isBag(props)) return [...out, `${name}: properties is not an object`];
  const transport: Record<string, string> = SDK.transport_keys;
  const allEvents: Record<string, Spec> = LANDING.all_events;
  const onlyOnAll: Record<string, Record<string, Spec> | undefined> = LANDING.only_on;
  const onlyOn = own(onlyOnAll, name) ? onlyOnAll[name] : undefined;
  for (const [key, value] of Object.entries(props)) {
    if (own(transport, key)) {
      if (!satisfies(transport[key], value, ctx)) at(`${key} ${JSON.stringify(value)} fails ${transport[key]}`);
    } else if (own(contract.standard_properties, key)) {
      if (!standardPropertyOk(key, value, ctx)) at(`standard property ${key} = ${JSON.stringify(value)}`);
    } else if (own(allEvents, key)) {
      if (!satisfies(allEvents[key], value, ctx)) at(`${key} ${JSON.stringify(value)} fails ${JSON.stringify(allEvents[key])}`);
    } else if (onlyOn && own(onlyOn, key)) {
      if (!satisfies(onlyOn[key], value, ctx)) at(`${key} ${JSON.stringify(value)} fails ${JSON.stringify(onlyOn[key])}`);
    } else if (def && own(def.required, key)) {
      if (!satisfies(def.required[key], value, ctx)) at(`${key} ${JSON.stringify(value)} fails ${JSON.stringify(def.required[key])}`);
    } else if (def && own(def.optional, key)) {
      if (!satisfies(def.optional[key], value, ctx)) at(`${key} ${JSON.stringify(value)} fails ${JSON.stringify(def.optional[key])}`);
    } else at(`property key ${key} is not on the allow-list`);
  }
  for (const key of [...Object.keys(transport), ...Object.keys(contract.standard_properties)]) if (!(key in props)) at(`missing ${key}`);
  if (def) for (const key of Object.keys(def.required)) if (!(key in props)) at(`missing required ${key}`);
  return out;
}

/** Problems of the request itself: method, host, path and the URL query (contract `request_envelope`). */
export function envelopeProblems(request: SentRequest, host: string): string[] {
  const out: string[] = [];
  if (request.method !== ENVELOPE.request.method) out.push(`method ${request.method}`);
  if (request.origin !== host) out.push(`host ${request.origin}`);
  if (request.path !== ENVELOPE.request.url_path) out.push(`path ${request.path}`);
  const query = ENVELOPE.url_query;
  for (const [key, value] of Object.entries(request.query)) {
    switch (key) {
      case "_": {
        // The integer rule of `_` is the contract's (V1, TD-052): its lexical form and its range are read from the
        // vendored file, not written here.
        const ok = query._.type === "integer" && new RegExp(query._.lexical).test(value) && Number(value) >= query._.min && Number(value) <= query._.max;
        if (!ok) out.push(`URL key _ = ${JSON.stringify(value)}`);
        break;
      }
      case "ver":
        if (value !== INSTALLED_SDK_VERSION || !PATTERN.semver.test(value)) out.push(`URL key ver = ${JSON.stringify(value)}`);
        break;
      case "compression":
        if (!query.compression.values.includes(value)) out.push(`URL key compression = ${JSON.stringify(value)}`);
        break;
      case "retry_count": {
        const ok = INTEGER_TEXT.test(value) && Number(value) >= query.retry_count.min && Number(value) <= query.retry_count.max;
        if (!ok) out.push(`URL key retry_count = ${JSON.stringify(value)}`);
        break;
      }
      default:
        out.push(`URL key ${key} is not an entry of request_envelope`);
    }
  }
  for (const [key, entry] of Object.entries(query)) if (entry.presence === "always" && !(key in request.query)) out.push(`URL key ${key} is missing`);
  // The raw URL must hold nothing besides the path and the listed keys (no fragment, no credentials).
  const raw = new URL(request.url);
  if (raw.hash !== "" || raw.username !== "" || raw.password !== "") out.push("URL has a fragment or credentials");
  if (!request.decoded) out.push("the body could not be decoded");
  else if (request.events.length === 0) out.push("the body holds no event");
  return out;
}

/** Every problem of a list of requests: envelope and events. Empty means all of them are inside the contract. */
export function requestProblems(requests: readonly SentRequest[], ctx: CheckContext & { host: string }): string[] {
  return requests.flatMap((request, i) => [...envelopeProblems(request, ctx.host), ...request.events.flatMap((event) => eventProblems(event, ctx))].map((problem) => `request ${i + 1} (${request.via}): ${problem}`));
}

/** Everything a request carries, as one text: the URL and the decoded body. For marker searches. */
export function requestText(request: SentRequest): string {
  return `${request.url}\n${JSON.stringify(request.events)}`;
}
