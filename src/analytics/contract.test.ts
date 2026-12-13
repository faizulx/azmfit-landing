// T-CON (ADR-0001 D2, evidence catalogue): the catalogue, the constants and the
// validators of this repo equal the vendored contract, version 2.
//
// `taxonomy.contract.json` in this folder is a byte-for-byte copy of the
// canonical contract (the sha256 comparison is a gate outside this repo). This
// file compares the code with that JSON, and with nothing else: no taxonomy
// document is read here. The coach studio and the mobile app carry the same
// file and their own version of this test, so an event, a property, a limit or a
// pattern changed on one side fails a test instead of splitting a funnel.
import { describe, expect, it } from "vitest";
import contract from "./taxonomy.contract.json";
import {
  CAMPAIGN_KEYS,
  CAPTURE_OUTCOMES,
  CTA_DESTINATIONS,
  CTA_IDS,
  DEFAULT_UTM_MEDIUM,
  DEFAULT_UTM_SOURCE,
  EVENTS,
  EVENT_SCHEMA,
  LANDING_CTA_PARAM,
  LANGS,
  PLATFORM,
  ROUTE_PLACEHOLDER,
  SDK_EVENTS_DROPPED_AND_REPORTED,
  SDK_PROPERTY_SPECS,
  STANDARD_PROPERTY_KEYS,
  TOP_LEVEL_KEYS,
  TRANSPORT_KEY_SPECS,
  cataloguedEventNames,
  isCampaignKey,
  sdkPropertyKeys,
  type CampaignProps,
  type EventDef,
  type EventProps,
  type LandingEvent,
} from "./catalogue";
import { standardProps } from "./client";
import { SDK_LANDING_OPTIONS, SDK_METHODS_CALLED_BY_THE_SEAM, SDK_OFF_SWITCHES, SDK_READ_ONLY_METHODS_CALLED_BY_THE_SEAM } from "./sdkConfig";
import {
  DIRECT_DOMAIN,
  DIRECT_REFERRER,
  INTEGER_MAX,
  PATTERNS,
  UNKNOWN_VERSION,
  isCampaignTag,
  isValidDate,
  isWebAppVersion,
  matchesSpec,
  originOrDirect,
  passesSdkSpec,
} from "./validators";

/** The surface of the contract this repo implements. */
const SURFACE = "landing";
const SDK = contract.sdk_properties;
const LANDING = SDK.landing;

type Spec = string | readonly string[] | { type: string; min: number; max: number };
interface SurfaceDef {
  required: Record<string, Spec>;
  optional: Record<string, Spec>;
}
const CONTRACT_EVENTS: Record<string, { id: string; web?: SurfaceDef; mobile?: SurfaceDef; landing?: SurfaceDef }> = contract.events;

/** The catalogue schema in the contract's JSON shape. */
function asContract(schema: Record<string, EventDef>): Record<string, SurfaceDef> {
  const out: Record<string, SurfaceDef> = {};
  for (const [name, def] of Object.entries(schema)) {
    out[name] = JSON.parse(JSON.stringify({ required: def.required, optional: def.optional ?? {} })) as SurfaceDef;
  }
  return out;
}
const CATALOGUE = asContract(EVENT_SCHEMA);

describe("T-CON: the vendored contract is version 2", () => {
  it("contract_version is 2", () => {
    expect(contract.contract_version).toBe(2);
  });
});

describe("T-CON: the catalogue equals the contract's landing events", () => {
  it("exactly the contract's landing events, with the same properties, specs and enum values", () => {
    const expected: Record<string, SurfaceDef> = {};
    for (const [name, entry] of Object.entries(CONTRACT_EVENTS)) if (entry[SURFACE]) expected[name] = entry[SURFACE];
    expect(Object.keys(expected).sort()).toEqual(["$pageview", "cta_clicked"]);
    expect(Object.keys(CATALOGUE).sort()).toEqual(Object.keys(expected).sort());
    expect(CATALOGUE).toEqual(expected);
  });

  it("an event of another surface is not in this catalogue", () => {
    const others = Object.entries(CONTRACT_EVENTS).filter(([, entry]) => !entry[SURFACE]).map(([name]) => name);
    expect(others.length).toBeGreaterThanOrEqual(15);
    for (const name of others) expect(cataloguedEventNames(), name).not.toContain(name);
  });

  it("what contract v2 removed is absent: `ai_quick_log`, `daily` and `is_first_for_client`", () => {
    const text = JSON.stringify({ CATALOGUE, EVENTS });
    for (const removed of ["ai_quick_log", "daily", "is_first_for_client"]) expect(text, removed).not.toContain(removed);
    const contractText = JSON.stringify(contract);
    expect(contractText).not.toContain("ai_quick_log");
    expect(contractText).not.toContain('"daily"');
    expect(JSON.stringify(contract.events)).not.toContain("is_first_for_client");
  });

  it("the name constants and the enums are derived from the schema (a name is spelled once)", () => {
    expect(EVENTS).toEqual({ $pageview: "$pageview", cta_clicked: "cta_clicked" });
    expect(cataloguedEventNames().sort()).toEqual(Object.keys(CATALOGUE).sort());
    expect(EVENT_SCHEMA.cta_clicked.required.cta_id).toBe(CTA_IDS);
    expect(EVENT_SCHEMA.cta_clicked.required.destination).toBe(CTA_DESTINATIONS);
    expect(EVENT_SCHEMA.$pageview.required.lang).toBe(LANGS);
    expect(EVENT_SCHEMA.cta_clicked.required.lang).toBe(LANGS);
  });

  it("standard properties, person properties and the placeholder", () => {
    expect([...STANDARD_PROPERTY_KEYS]).toEqual(Object.keys(contract.standard_properties));
    expect(contract.standard_properties.platform).toContain(PLATFORM);
    expect([...LANGS]).toEqual(contract.standard_properties.app_language);
    expect(Object.keys(standardProps("azmfit.co", "en"))).toEqual([...STANDARD_PROPERTY_KEYS]);
    // The landing site never identifies a visitor: no person property, and no event on which a person bag may be.
    expect(contract.person_properties[SURFACE]).toEqual({ set: [], set_once: [], legacy_pii: [] });
    expect(SDK.person_bags[SURFACE]).toEqual({});
    expect(ROUTE_PLACEHOLDER).toBe(contract.route_placeholders[SURFACE]);
    expect(contract.app_version_by_surface[SURFACE]).toBe("web_app_version");
  });
});

describe("T-CON: campaign hand-off (contract `campaign_handoff`)", () => {
  const handoff = contract.campaign_handoff;

  it("the parameters of the link, its defaults and the rule", () => {
    expect(handoff.from).toBe(SURFACE);
    expect([...CAMPAIGN_KEYS, LANDING_CTA_PARAM]).toEqual(handoff.params);
    expect({ utm_source: DEFAULT_UTM_SOURCE, utm_medium: DEFAULT_UTM_MEDIUM }).toEqual(handoff.defaults);
    expect(handoff.value_spec).toBe("campaign_tag");
    // Every CTA id is a valid campaign tag, so `landing_cta` and the default `utm_campaign` always pass the rule.
    for (const id of CTA_IDS) expect(isCampaignTag(id), id).toBe(true);
    expect(CTA_IDS as readonly string[]).toContain(handoff.example.cta_id);
  });

  it("the page view declares the three utm keys as its only optional properties; the click declares none", () => {
    expect(Object.keys(CATALOGUE.$pageview.optional)).toEqual([...CAMPAIGN_KEYS]);
    expect(Object.keys(CATALOGUE.cta_clicked.optional)).toEqual([]);
    // The guard writes every optional property of this catalogue from the page's query string. That holds only
    // while each of them is a campaign key: an optional property of another kind must fail here first.
    for (const def of Object.values(CATALOGUE)) for (const key of Object.keys(def.optional)) expect(isCampaignKey(key), key).toBe(true);
    for (const def of Object.values(CATALOGUE)) expect(Object.keys({ ...def.required, ...def.optional })).not.toContain(LANDING_CTA_PARAM);
  });
});

describe("T-CON: value specs and their limits", () => {
  it("every spec the landing events use is one this repo's validator knows", () => {
    const used = new Set<string>();
    for (const def of Object.values(CATALOGUE)) {
      for (const spec of [...Object.values(def.required), ...Object.values(def.optional)]) {
        expect(typeof spec === "string" || Array.isArray(spec), JSON.stringify(spec)).toBe(true);
        if (typeof spec === "string") used.add(spec);
      }
    }
    expect([...used].sort()).toEqual(["campaign_tag", "domain", "route"]);
    for (const spec of used) expect(Object.keys(contract.value_specs), spec).toContain(spec);
  });

  it("integer: whole number, 0 to 100000, never clamped", () => {
    expect(contract.value_specs.integer).toBe("whole number, 0 to 100000");
    expect(INTEGER_MAX).toBe(100000);
    for (const value of [0, 1, 99999, 100000]) expect(matchesSpec("integer", value), String(value)).toBe(true);
    for (const value of [-1, 100001, 1.5, Number.NaN, Number.POSITIVE_INFINITY, "3", null, undefined, true]) expect(matchesSpec("integer", value), String(value)).toBe(false);
  });

  it("boolean, enum, domain and route", () => {
    expect(matchesSpec("boolean", true)).toBe(true);
    for (const value of ["true", 1, 0, null]) expect(matchesSpec("boolean", value), String(value)).toBe(false);
    expect(matchesSpec(CTA_IDS, "hero_start")).toBe(true);
    for (const value of ["made_up", "Hero_start", "", 0, ["hero_start"]]) expect(matchesSpec(CTA_IDS, value), String(value)).toBe(false);
    expect(matchesSpec("domain", "referrer.example.net")).toBe(true);
    expect(matchesSpec("domain", DIRECT_DOMAIN)).toBe(true);
    expect(contract.value_specs.domain).toContain(`'${DIRECT_DOMAIN}'`);
    for (const value of ["https://referrer.example.net", "referrer.example.net/path", "Referrer.Example", "", "a b", "referrer.example.net:8080"]) expect(matchesSpec("domain", value), value).toBe(false);
    expect(matchesSpec("route", "/en/privacy/")).toBe(true);
    expect(matchesSpec("route", ROUTE_PLACEHOLDER)).toBe(true);
    for (const value of ["/clients/qa-name", "/qa", "en", "", "/en/?x=1"]) expect(matchesSpec("route", value), value).toBe(false);
  });

  it("the patterns are the ones written in the contract", () => {
    expect(contract.value_specs.campaign_tag).toContain(PATTERNS.campaign_tag.source);
    expect(contract.value_specs.web_app_version).toContain(PATTERNS.web_app_version_sha.source);
    expect(contract.value_specs.web_app_version).toContain(`'${UNKNOWN_VERSION}'`);
    // JSON text holds each backslash once; a RegExp source holds it as written.
    expect(SDK.value_specs.semver).toContain(PATTERNS.semver.source);
    expect(SDK.value_specs.uuid).toContain(PATTERNS.uuid.source);
    expect(SDK.value_specs.host).toContain(PATTERNS.host.source);
    expect(SDK.value_specs.sdk_label).toContain(PATTERNS.sdk_label.source);
    expect(SDK.value_specs.version_label).toContain(PATTERNS.version_label.source);
    expect(SDK.value_specs.origin_or_direct).toContain(`'${DIRECT_REFERRER}'`);
    expect(SDK.value_specs.domain_or_direct).toContain(`'${DIRECT_REFERRER}'`);
    for (const pattern of Object.values(PATTERNS)) {
      expect(pattern.source.startsWith("^"), pattern.source).toBe(true);
      expect(pattern.source.endsWith("$"), pattern.source).toBe(true);
      expect(pattern.flags).toBe("");
    }
  });

  it("the validators of what the SDK adds: each passes its own form and rejects the rest whole", () => {
    const key = "phc_test_key";
    const cases: [Parameters<typeof passesSdkSpec>[0], unknown[], unknown[]][] = [
      ["semver", ["1.396.4", "0.0.0"], ["1.396", "1.396.4-beta", "v1.2.3", " 1.2.3", 1.2, null]],
      ["uuid", ["0f8fad5b-d9cb-469f-a165-70867728950e"], ["0F8FAD5B-D9CB-469F-A165-70867728950E", "0f8fad5bd9cb469fa16570867728950e", "qa-name", "", 7]],
      ["host", ["azmfit.co", "localhost:4321", "www.azmfit.co"], ["azmfit.co/en/", "https://azmfit.co", "AzmFit.co", "", "a b", "azmfit.co:port"]],
      ["origin_or_direct", ["https://referrer.example.net", "http://localhost:4321", DIRECT_REFERRER], ["https://referrer.example.net/", "https://referrer.example.net/x", "referrer.example.net", "javascript:alert(1)", "direct", "", 3]],
      ["domain_or_direct", ["referrer.example.net", DIRECT_REFERRER], ["https://referrer.example.net", "referrer.example.net/x", "Referrer.example", "", null]],
      ["sdk_label", ["Mobile Safari", "Chrome iOS", "Mac OS X", "Desktop"], ["", "a".repeat(41), "Chrome<script>", "a/b", "é", 5]],
      ["version_label", ["17.2", "10_15_7", "0"], ["", "17.2 beta", "17-2", "1".repeat(21), 17]],
      ["number_or_null", [17, 0, 17.5, null], ["17", Number.NaN, Number.POSITIVE_INFINITY, undefined, true]],
      ["boolean", [true, false], ["true", 0, null, undefined]],
      ["route", ["/en/", ROUTE_PLACEHOLDER], ["/clients/qa-name", "/en", ""]],
      ["project_key", [key], ["phc_other", "", null, undefined]],
      [["web"], ["web"], ["posthog-js", "Web", "", 1]],
    ];
    for (const [spec, valid, invalid] of cases) {
      for (const value of valid) expect(passesSdkSpec(spec, value, key), `${JSON.stringify(spec)} ${JSON.stringify(value)}`).toBe(true);
      for (const value of invalid) expect(passesSdkSpec(spec, value, key), `${JSON.stringify(spec)} ${JSON.stringify(value)}`).toBe(false);
    }
    // A bundle with no configured key accepts no token.
    expect(passesSdkSpec("project_key", "", "")).toBe(false);
    // The referrer is reduced to its origin, or left out.
    expect(originOrDirect("https://referrer.example.net/clients/qa-name?x=1#y")).toBe("https://referrer.example.net");
    expect(originOrDirect("ftp://referrer.example.net/")).toBeUndefined();
    // Timestamp: a Date with a finite time value, nothing else.
    expect(SDK.value_specs.timestamp).toContain("a Date object with a finite time value");
    expect(isValidDate(new Date(0))).toBe(true);
    for (const value of [new Date("qa"), "2026-12-13T12:00:00.000Z", 1797163200000, null, undefined, {}, { getTime: () => 0 }]) expect(isValidDate(value), String(value)).toBe(false);
    // app_version: a short commit SHA or `dev`.
    for (const value of ["0123abc", UNKNOWN_VERSION]) expect(isWebAppVersion(value), value).toBe(true);
    for (const value of ["0123ABC", "0123abcd", "", "test", null, 1234567]) expect(isWebAppVersion(value), String(value)).toBe(false);
  });
});

describe("T-CON: the vectors of the contract", () => {
  it("campaign_tag_vectors", () => {
    expect(contract.campaign_tag_vectors.valid.length).toBeGreaterThanOrEqual(7);
    expect(contract.campaign_tag_vectors.invalid.length).toBeGreaterThanOrEqual(14);
    for (const value of contract.campaign_tag_vectors.valid) expect(isCampaignTag(value), value).toBe(true);
    for (const value of contract.campaign_tag_vectors.invalid) expect(isCampaignTag(value), JSON.stringify(value)).toBe(false);
  });

  it("is_internal_vectors.landing_hosts", () => {
    const vectors = contract.is_internal_vectors.landing_hosts;
    expect(vectors.site).toBe(import.meta.env.SITE);
    for (const { host, expected } of vectors.cases) expect(standardProps(host, "en").is_internal, host).toBe(expected);
  });
});

describe("T-CON: capture outcomes (contract `capture_outcomes`)", () => {
  it("the four outcomes", () => {
    expect([...CAPTURE_OUTCOMES]).toEqual(Object.keys(contract.capture_outcomes.values));
  });
});

describe("T-CON: what the SDK adds (contract `sdk_properties`)", () => {
  it("transport keys, top-level keys and the SDK's own events", () => {
    expect(TRANSPORT_KEY_SPECS).toEqual(SDK.transport_keys);
    expect([...TOP_LEVEL_KEYS]).toEqual(Object.keys(SDK.top_level_keys.all_events));
    // No SDK event leaves the landing site, and no key is allowed on a single event only.
    expect(LANDING.sdk_events).toEqual([]);
    expect(LANDING.only_on).toEqual({});
    expect(SDK_EVENTS_DROPPED_AND_REPORTED).toEqual(LANDING.sdk_events_dropped_and_reported);
    expect(contract.error_reporting.codes).toContain(SDK_EVENTS_DROPPED_AND_REPORTED.$$client_ingestion_warning);
  });

  it("the `$` keys of every event, with their specs", () => {
    expect(SDK_PROPERTY_SPECS).toEqual(LANDING.all_events);
    expect(Object.keys(SDK_PROPERTY_SPECS)).toHaveLength(15);
    const named = [...Object.keys(SDK.value_specs), ...Object.keys(contract.value_specs)];
    for (const spec of Object.values(LANDING.all_events)) if (typeof spec === "string") expect(named, spec).toContain(spec);
  });

  it("every key a report detail may name is a key of this block", () => {
    expect(sdkPropertyKeys().sort()).toEqual([...Object.keys(SDK.transport_keys), ...Object.keys(SDK.top_level_keys.all_events), ...Object.keys(LANDING.all_events)].sort());
  });
});

describe("T-CON: the SDK configuration (contract `sdk_config`)", () => {
  const { sdk_methods_called_by_the_seam: methods, sdk_read_only_methods_called_by_the_seam: readOnly, ...options } = SDK.sdk_config.landing;

  it("the off switches, the surface's options and the methods of the seam are the contract's, key by key", () => {
    expect(SDK_OFF_SWITCHES).toEqual(SDK.sdk_config.off_switches);
    expect(SDK_LANDING_OPTIONS).toEqual(options);
    expect([...SDK_METHODS_CALLED_BY_THE_SEAM]).toEqual(methods);
    expect([...SDK_READ_ONLY_METHODS_CALLED_BY_THE_SEAM]).toEqual(readOnly);
  });
});

// ---- Type-level checks ---------------------------------------------------------
// The derived property types are part of the contract with call sites. Each line
// below fails `npm run typecheck` when the relation stops holding (the value
// `true` or `false` is no longer assignable), so no check is suppressed.
type Assignable<A, B> = [A] extends [B] ? true : false;
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;

const typeChecks = {
  allNames: true satisfies Same<LandingEvent, "$pageview" | "cta_clicked">,
  ctaKeysExact: true satisfies Same<keyof EventProps["cta_clicked"], "cta_id" | "destination" | "lang">,
  ctaIdIsEnum: false satisfies Assignable<{ cta_id: "made_up"; destination: "coach_app"; lang: "en" }, EventProps["cta_clicked"]>,
  langIsEnum: true satisfies Same<EventProps["cta_clicked"]["lang"], "en" | "ar">,
  missingRequiredRejected: false satisfies Assignable<{ route: string; lang: "en" }, EventProps["$pageview"]>,
  // Campaign tags are written by the guard from the page's query string: no call site can pass one (ADR D7).
  pageviewKeysExact: true satisfies Same<keyof EventProps["$pageview"], "route" | "lang" | "referrer_domain">,
  campaignShape: true satisfies Same<CampaignProps, { utm_source?: string; utm_medium?: string; utm_campaign?: string }>,
  namesAreLiterals: true satisfies Same<(typeof EVENTS)["cta_clicked"], "cta_clicked">,
};

describe("T-CON: derived property types", () => {
  it("the compile-time relations hold (this test exists so the checks above are compiled and counted)", () => {
    expect(Object.keys(typeChecks)).toHaveLength(8);
  });
});
