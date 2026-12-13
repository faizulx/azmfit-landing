// T-P1d and T-C2c (ADR-0001 D3, D6, D7; evidence catalogue): the event guard of
// the landing site and the pure helpers around it.
//
//   Part 1  the first reviewer's fixture, fed to the FINAL guard: the function
//           the seam hands to the SDK as `before_send`. It is taken from the
//           seam, not imported, so this part exercises whatever guard the page
//           would run.
//   Part 2  the rules of the guard one by one, on `buildOutgoingEvent`: the
//           boundary cases and the negative cases that apply to this surface;
//           the placeholder `/other`; a person bag on any landing event is dropped.
//   Part 3  T-C2c: every vector of the contract's `campaign_tag_vectors`.
//   Part 4  the helpers of the page.
import { beforeEach, describe, expect, it, vi } from "vitest";

const sdk = vi.hoisted(() => ({ init: vi.fn(), capture: vi.fn() }));
vi.mock("posthog-js", () => ({ default: sdk }));

import contract from "./taxonomy.contract.json";
import { EVENT_SCHEMA } from "./catalogue";
import { initLandingAnalytics } from "./client";
import { resetReportedAnalyticsErrors } from "./report";
import {
  appVersion,
  buildOutgoingEvent,
  coachAppHref,
  isProductionHost,
  langOf,
  readCampaign,
  referrerDomain,
  undeclaredProps,
  validSlug,
  type GuardContext,
} from "./sanitize";
import { TEST_APP_VERSION } from "./testing/buildStamp";
import { PATTERNS, matchesSpec } from "./validators";

const KEY = "phc_test_key";
const UUID_A = "0f8fad5b-d9cb-469f-a165-70867728950e";
const UUID_B = "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";
const UUID_C = "01a26f46-2e00-7576-8ec5-9c7ad86a4a66";
const AT = new Date("2026-12-13T12:00:00.000Z");
const MARKER_URL = "https://example.invalid/clients/qa-name?email=qa@example.invalid&token=qa-secret#qa-frag";
const STANDARD = { platform: "landing", app_version: TEST_APP_VERSION, is_internal: false, app_language: "en" } as const;

type Bag = Record<string, unknown>;
type Guard = (event: unknown) => { uuid: string; event: string; properties: Bag; timestamp: Date } | null;

/** A URL nested `depth` levels deep. */
function nested(depth: number, leaf: unknown): unknown {
  let value: unknown = leaf;
  for (let i = 0; i < depth; i += 1) value = i % 2 === 0 ? { [`level${i}`]: value } : [value];
  return value;
}

/** An event as the SDK builds it before it calls the guard: the transport keys, what it adds by itself, and ours. */
function sdkEvent(name: string, properties: Bag, top: Bag = {}): Bag {
  return {
    uuid: UUID_A,
    event: name,
    timestamp: new Date(AT.getTime()),
    properties: {
      token: KEY,
      distinct_id: UUID_B,
      $session_id: UUID_C,
      $lib: "web",
      $lib_version: "1.396.4",
      $process_person_profile: false,
      $is_identified: false,
      $current_url: "https://azmfit.co/en/?gclid=qa-click&email=qa@example.invalid#qa-frag",
      $pathname: "/en/",
      $host: "azmfit.co",
      $referrer: "https://referrer.example.net/clients/qa-name?marker=qa-canary",
      $referring_domain: "referrer.example.net",
      $browser: "Safari",
      $browser_version: 17,
      $os: "Linux",
      $device_type: "Desktop",
      ...properties,
    },
    ...top,
  };
}
const PAGEVIEW: Bag = { route: "/en/", lang: "en", referrer_domain: "referrer.example.net" };
const CLICK: Bag = { cta_id: "hero_start", destination: "coach_app", lang: "en" };

const sentry = { captureMessage: vi.fn(), captureException: vi.fn() };
const sentryReports = (): (string | undefined)[][] =>
  sentry.captureMessage.mock.calls.map((call) => {
    const tags = (call[1] as { tags: Record<string, string> }).tags;
    return [tags.analytics_op, tags.analytics_code, tags.analytics_detail];
  });

// ---- Part 1: the final guard, taken from the seam -------------------------------------------

describe("T-P1d: the first reviewer's fixture, fed to the guard the seam hands to the SDK", () => {
  let guard: Guard;
  let dispose: () => void = () => undefined;

  beforeEach(() => {
    sdk.init.mockReset();
    sdk.capture.mockReset();
    sdk.capture.mockImplementation((event: string) => ({ event }));
    sentry.captureMessage.mockReset();
    sentry.captureException.mockReset();
    resetReportedAnalyticsErrors();
    window.Sentry = sentry;
    dispose();
    window.history.replaceState({}, "", "/en/?gclid=qa-click&email=qa@example.invalid");
    document.documentElement.lang = "en";
    document.body.innerHTML = "";
    dispose = initLandingAnalytics(window);
    guard = (sdk.init.mock.calls[0][1] as { before_send: Guard }).before_send;
  });

  it("an unknown `$` string, a path and a URL nested eight levels under a `$` key: none survives", () => {
    const out = guard(
      sdkEvent("$pageview", {
        ...PAGEVIEW,
        $unknown: "qa-free-string",
        $pathname: "/clients/qa-name",
        $nested: nested(8, MARKER_URL),
      }),
    );
    expect(out).not.toBeNull();
    const properties = out?.properties ?? {};
    expect(properties).not.toHaveProperty("$unknown");
    expect(properties).not.toHaveProperty("$nested");
    // The location is rebuilt from the page and the route table; the incoming path is never copied.
    expect([properties.$pathname, properties.$current_url, properties.route]).toEqual(["/en/", "https://azmfit.co/en/", "/en/"]);
    expect(JSON.stringify(out)).not.toContain("qa");
  });

  it("a path that is not a page of the site, sent as the route of our own event: the event is not sent, and that is reported", () => {
    const out = guard(sdkEvent("$pageview", { ...PAGEVIEW, route: "/clients/qa-name" }));
    expect(out).toBeNull();
    expect(sentryReports()).toEqual([["before_send", "invalid_value", "$pageview.route"]]);
    expect(sentry.captureException).not.toHaveBeenCalled();
  });

  it("the placeholder `/other` is a route; a query string or a hash on a route is not", () => {
    expect(guard(sdkEvent("$pageview", { ...PAGEVIEW, route: "/other" }))?.properties.route).toBe("/other");
    expect(guard(sdkEvent("$pageview", { ...PAGEVIEW, route: "/en/?email=qa@example.invalid" }))).toBeNull();
    expect(guard(sdkEvent("$pageview", { ...PAGEVIEW, route: "/en/#qa-frag" }))).toBeNull();
  });

  it("a person bag on any landing event is dropped, at the top level and in the properties", () => {
    const bag = { email: "qa@example.invalid", name: "qa-name", $initial_referrer: MARKER_URL };
    for (const [name, own] of [["$pageview", PAGEVIEW], ["cta_clicked", CLICK]] as const) {
      const out = guard(sdkEvent(name, { ...own, $set: bag, $set_once: bag, $unset: ["qa-key"] }, { $set: bag, $set_once: bag, $unset: ["qa-key"] }));
      expect(out, name).not.toBeNull();
      expect(Object.keys(out ?? {}).sort(), name).toEqual(["event", "properties", "timestamp", "uuid"]);
      for (const key of ["$set", "$set_once", "$unset"]) expect(out?.properties, `${name} ${key}`).not.toHaveProperty(key);
      expect(JSON.stringify(out), name).not.toContain("qa");
    }
  });

  it("an event that is not in the catalogue, and the SDK's rate-limit warning, are not sent; each is reported", () => {
    expect(guard(sdkEvent("$autocapture", { $el_text: "qa-text" }))).toBeNull();
    expect(guard(sdkEvent("$identify", {}, { $set: { email: "qa@example.invalid" } }))).toBeNull();
    expect(guard(sdkEvent("$$client_ingestion_warning", { $$client_ingestion_warning_message: "qa-message" }))).toBeNull();
    expect(sentryReports()).toEqual([
      ["before_send", "unknown_event", undefined],
      ["before_send", "sdk_rate_limited", undefined],
    ]);
  });

  it("the four standard properties are the guard's: a value of the same name on the incoming event is ignored", () => {
    const out = guard(sdkEvent("cta_clicked", { ...CLICK, platform: "qa-platform", app_version: "aaaaaaa", is_internal: true, app_language: "ar" }));
    const p = out?.properties ?? {};
    expect({ platform: p.platform, app_version: p.app_version, is_internal: p.is_internal, app_language: p.app_language }).toEqual(STANDARD);
  });
});

// ---- Part 2: the rules, one by one ------------------------------------------------------------

function contextWith(overrides: Partial<GuardContext> = {}): { ctx: GuardContext; reports: (string | undefined)[][] } {
  const reports: (string | undefined)[][] = [];
  const ctx: GuardContext = {
    projectKey: KEY,
    standard: () => STANDARD,
    location: () => ({ origin: "https://azmfit.co", pathname: "/en/" }),
    campaign: () => ({}),
    report: (code, detail) => {
      reports.push([code, detail]);
    },
    ...overrides,
  };
  return { ctx, reports };
}
const build = (event: unknown, overrides: Partial<GuardContext> = {}) => {
  const { ctx, reports } = contextWith(overrides);
  return { out: buildOutgoingEvent(event, ctx), reports };
};

describe("T-P1d: the guard builds the event from the allow-list", () => {
  it("an ordinary page view: exactly the allow-listed keys, each rebuilt or validated", () => {
    const { out, reports } = build(sdkEvent("$pageview", PAGEVIEW));
    expect(reports).toEqual([]);
    expect(out).toEqual({
      uuid: UUID_A,
      event: "$pageview",
      timestamp: AT,
      properties: {
        token: KEY,
        distinct_id: UUID_B,
        ...STANDARD,
        $lib: "web",
        $lib_version: "1.396.4",
        $process_person_profile: false,
        $is_identified: false,
        $session_id: UUID_C,
        $current_url: "https://azmfit.co/en/",
        $pathname: "/en/",
        $host: "azmfit.co",
        $referrer: "https://referrer.example.net",
        $referring_domain: "referrer.example.net",
        $browser: "Safari",
        $browser_version: 17,
        $os: "Linux",
        $device_type: "Desktop",
        ...PAGEVIEW,
      },
    });
  });

  it("builds a new event: the SDK's event is not edited and not returned", () => {
    const incoming = sdkEvent("cta_clicked", { ...CLICK, $unknown: "qa" });
    const before = JSON.stringify(incoming);
    const { out } = build(incoming);
    expect(out).not.toBe(incoming);
    expect(out?.properties).not.toBe(incoming.properties);
    expect(out?.timestamp).not.toBe(incoming.timestamp);
    expect(out?.timestamp).toEqual(incoming.timestamp);
    expect(JSON.stringify(incoming)).toBe(before);
  });

  it("every `$` key that is not on the list is dropped, whatever it holds", () => {
    const dropped: Bag = {
      $raw_user_agent: "qa-agent",
      $device_id: UUID_B,
      $user_id: "qa-user",
      $window_id: UUID_C,
      $insert_id: "qa-insert",
      $time: 1797163200,
      $pageview_id: UUID_C,
      $prev_pageview_pathname: "/clients/qa-name",
      $session_entry_url: MARKER_URL,
      $session_entry_gclid: "qa-click",
      $session_entry_referrer: MARKER_URL,
      $initial_current_url: MARKER_URL,
      $initial_gclid: "qa-click",
      $timezone: "qa/zone",
      $timezone_offset: -180,
      $browser_language: "qa-lang",
      $screen_height: 800,
      $screen_width: 1280,
      $viewport_height: 700,
      $viewport_width: 1200,
      $lib_custom_api_host: "https://example.invalid",
      $sdk_debug_retry_queue_size: 3,
      $exception_list: [{ type: "Error", value: "qa-message" }],
      $el_text: "qa-text",
      $some_future_key: nested(8, MARKER_URL),
    };
    const { out } = build(sdkEvent("cta_clicked", { ...CLICK, ...dropped }));
    for (const key of Object.keys(dropped)) expect(out?.properties, key).not.toHaveProperty(key);
    expect(JSON.stringify(out)).not.toContain("qa");
  });

  it("every non-`$` key the SDK adds, and every key the event does not declare, is dropped", () => {
    const extra: Bag = { title: "qa-name - qa-title", navigation_type: "qa-nav", gclid: "qa-click", fbclid: "qa-fb", utm_content: "qa-content", utm_term: "qa-term", landing_cta: "hero_start", email: "qa@example.invalid", route: "/en/", free_text: "qa" };
    const { out } = build(sdkEvent("cta_clicked", { ...CLICK, ...extra }));
    expect(Object.keys(out?.properties ?? {}).filter((k) => !k.startsWith("$")).sort()).toEqual(["app_language", "app_version", "cta_id", "destination", "distinct_id", "is_internal", "lang", "platform", "token"]);
  });

  it("a listed `$` key leaves only when its value passes its spec; a failing one is left out", () => {
    const failing: Bag = {
      $lib: "qa-lib",
      $lib_version: "1.396.4-qa",
      $process_person_profile: "true",
      $is_identified: 0,
      $session_id: "qa-session",
      $host: "azmfit.co/qa-path",
      $referrer: "javascript:qa()",
      $referring_domain: "referrer.example.net/qa",
      $browser: "qa<script>",
      $browser_version: "17",
      $os: "qa/os",
      $os_version: "17 qa",
      $device_type: "qa:device",
    };
    const { out, reports } = build(sdkEvent("cta_clicked", { ...CLICK, ...failing }));
    expect(reports).toEqual([]);
    for (const key of Object.keys(failing)) expect(out?.properties, key).not.toHaveProperty(key);
    expect(JSON.stringify(out)).not.toContain("qa");
    // The same keys with valid values leave.
    const { out: ok } = build(sdkEvent("cta_clicked", { ...CLICK, $os_version: "17.2", $referrer: "$direct", $referring_domain: "$direct", $browser_version: null }));
    expect([ok?.properties.$os_version, ok?.properties.$referrer, ok?.properties.$referring_domain, ok?.properties.$browser_version]).toEqual(["17.2", "$direct", "$direct", null]);
  });

  it("the referrer leaves as an origin only: no path, no query, no credentials", () => {
    const of = (value: unknown) => build(sdkEvent("cta_clicked", { ...CLICK, $referrer: value })).out?.properties.$referrer;
    expect(of("https://referrer.example.net/clients/qa-name?marker=qa#frag")).toBe("https://referrer.example.net");
    expect(of("https://qa-user:qa-pass@referrer.example.net:8443/x")).toBe("https://referrer.example.net:8443");
    expect(of("android-app://qa.example")).toBeUndefined();
    expect(of(42)).toBeUndefined();
    expect(of(undefined)).toBeUndefined();
  });

  it("page locations are built from the page and the route table, never copied", () => {
    const at = (pathname: string, origin = "https://azmfit.co") =>
      build(sdkEvent("cta_clicked", { ...CLICK, $current_url: MARKER_URL, $pathname: "/clients/qa-name" }), { location: () => ({ origin, pathname }) }).out?.properties ?? {};
    expect([at("/ar/privacy/").$current_url, at("/ar/privacy/").$pathname]).toEqual(["https://azmfit.co/ar/privacy/", "/ar/privacy/"]);
    expect([at("/clients/qa-name").$current_url, at("/clients/qa-name").$pathname]).toEqual(["https://azmfit.co/other", "/other"]);
    expect(at("/en/?email=qa@example.invalid#qa").$pathname).toBe("/en/");
    // An origin that is not a plain http(s) origin: the URL is left out, the route stays.
    expect(at("/en/", "null").$current_url).toBeUndefined();
    expect(at("/en/", "null").$pathname).toBe("/en/");
  });

  it("campaign tags come from the page's query string, validated again; the SDK's own copies are never used", () => {
    const sdkCopies = { utm_source: "Qa-Source", utm_medium: "qa medium", utm_campaign: "qa-campaign" };
    const none = build(sdkEvent("$pageview", { ...PAGEVIEW, ...sdkCopies }));
    expect(none.reports).toEqual([]);
    expect(Object.keys(none.out?.properties ?? {}).filter((k) => k.startsWith("utm_"))).toEqual([]);
    const some = build(sdkEvent("$pageview", { ...PAGEVIEW, ...sdkCopies }), { campaign: () => ({ utm_source: "partner", utm_campaign: "dec_launch" }) });
    expect([some.out?.properties.utm_source, some.out?.properties.utm_medium, some.out?.properties.utm_campaign]).toEqual(["partner", undefined, "dec_launch"]);
    // A value that is not a tag does not leave, even when the context hands it over.
    const bad = build(sdkEvent("$pageview", PAGEVIEW), { campaign: () => ({ utm_source: "Partner", utm_medium: "a/b" }) });
    expect(Object.keys(bad.out?.properties ?? {}).filter((k) => k.startsWith("utm_"))).toEqual([]);
    // An event that declares no campaign tag never carries one.
    const click = build(sdkEvent("cta_clicked", { ...CLICK, ...sdkCopies }), { campaign: () => ({ utm_source: "partner" }) });
    expect(Object.keys(click.out?.properties ?? {}).filter((k) => k.startsWith("utm_"))).toEqual([]);
  });
});

describe("T-P1d: what is not sent, and how it is reported", () => {
  it("transport, identity and time: an event on which one fails is not sent, reported with the field name", () => {
    const cases: [string, Bag, Bag, string][] = [
      ["a foreign token", { token: "phc_other" }, {}, "token"],
      ["an empty token", { token: "" }, {}, "token"],
      ["a missing token", { token: undefined }, {}, "token"],
      ["a distinct id that is not a UUID", { distinct_id: "qa-name" }, {}, "distinct_id"],
      ["an upper-case distinct id", { distinct_id: UUID_B.toUpperCase() }, {}, "distinct_id"],
      ["an e-mail as distinct id", { distinct_id: "qa@example.invalid" }, {}, "distinct_id"],
      ["an invalid uuid", {}, { uuid: "qa-uuid" }, "uuid"],
      ["a missing uuid", {}, { uuid: undefined }, "uuid"],
      ["a timestamp that is a string", {}, { timestamp: "2026-12-13T12:00:00.000Z" }, "timestamp"],
      ["a timestamp that is a number", {}, { timestamp: 1797163200000 }, "timestamp"],
      ["a timestamp that is an object", {}, { timestamp: { qa: 1 } }, "timestamp"],
      ["an invalid date", {}, { timestamp: new Date("qa") }, "timestamp"],
      ["a missing timestamp", {}, { timestamp: undefined }, "timestamp"],
    ];
    for (const [label, properties, top, field] of cases) {
      const { out, reports } = build(sdkEvent("cta_clicked", { ...CLICK, ...properties }, top));
      expect(out, label).toBeNull();
      expect(reports, label).toEqual([["invalid_value", field]]);
    }
  });

  it("a project key that was never configured accepts no token at all", () => {
    expect(build(sdkEvent("cta_clicked", { ...CLICK, token: "" }), { projectKey: "" }).out).toBeNull();
  });

  it("a required property that fails stops the event; nothing of the value is reported", () => {
    const cases: [string, Bag, string][] = [
      ["$pageview", { ...PAGEVIEW, route: "/clients/qa-name" }, "$pageview.route"],
      ["$pageview", { ...PAGEVIEW, lang: "qa" }, "$pageview.lang"],
      ["$pageview", { ...PAGEVIEW, referrer_domain: "https://referrer.example.net/qa" }, "$pageview.referrer_domain"],
      ["$pageview", { route: "/en/", lang: "en" }, "$pageview.referrer_domain"],
      ["cta_clicked", { ...CLICK, cta_id: "Start free today! qa" }, "cta_clicked.cta_id"],
      ["cta_clicked", { ...CLICK, destination: "qa" }, "cta_clicked.destination"],
      ["cta_clicked", { ...CLICK, lang: undefined }, "cta_clicked.lang"],
    ];
    for (const [name, properties, detail] of cases) {
      const { out, reports } = build(sdkEvent(name, properties));
      expect(out, detail).toBeNull();
      expect(reports, detail).toEqual([["invalid_value", detail]]);
    }
  });

  it("an unknown event and a malformed event are dropped and reported without a detail", () => {
    for (const event of [sdkEvent("qa_event", {}), sdkEvent("$pageleave", {}), sdkEvent("$set", { $set: { email: "qa@example.invalid" } }), { event: 42 }, null, undefined, "qa", [], 7]) {
      const { out, reports } = build(event);
      expect(out).toBeNull();
      expect(reports).toEqual([["unknown_event", undefined]]);
    }
  });

  it("the SDK's rate-limit warning is dropped and reported as `sdk_rate_limited`", () => {
    const { out, reports } = build(sdkEvent("$$client_ingestion_warning", { $$client_ingestion_warning_message: "qa" }));
    expect(out).toBeNull();
    expect(reports).toEqual([["sdk_rate_limited", undefined]]);
    expect(contract.sdk_properties.landing.sdk_events_dropped_and_reported).toEqual({ $$client_ingestion_warning: "sdk_rate_limited" });
  });

  it("a throw inside the guard drops the event; a report that throws does not get out either", () => {
    const hostile = sdkEvent("cta_clicked", CLICK);
    Object.defineProperty(hostile, "properties", {
      get() {
        throw new Error("qa-message");
      },
    });
    expect(build(hostile).reports).toEqual([["guard_failed", undefined]]);
    expect(build(hostile).out).toBeNull();
    const throwingContext = (part: Partial<GuardContext>) => () => buildOutgoingEvent(sdkEvent("cta_clicked", CLICK), contextWith(part).ctx);
    const fail = (): never => {
      throw new Error("qa-message");
    };
    expect(throwingContext({ standard: fail })()).toBeNull();
    expect(throwingContext({ location: fail })()).toBeNull();
    expect(throwingContext({ report: fail })).not.toThrow();
    expect(throwingContext({ standard: fail, report: fail })()).toBeNull();
    // A report that throws while an event is being dropped: the event is still not sent.
    expect(buildOutgoingEvent(sdkEvent("qa_event", {}), contextWith({ report: fail }).ctx)).toBeNull();
  });

  it("the seam leaves out what the catalogue does not declare for an event, campaign tags included", () => {
    expect(undeclaredProps("cta_clicked", CLICK)).toEqual([]);
    expect(undeclaredProps("$pageview", PAGEVIEW)).toEqual([]);
    expect(undeclaredProps("cta_clicked", { ...CLICK, label: "qa", route: "/en/" })).toEqual(["label", "route"]);
    expect(undeclaredProps("$pageview", { ...PAGEVIEW, utm_source: "partner", landing_cta: "hero_start" })).toEqual(["utm_source", "landing_cta"]);
    expect(undeclaredProps("qa_event", { anything: 1 })).toEqual(["anything"]);
  });
});

describe("T-P1d: non-regression against the guard of the reviewed head (ac002ac)", () => {
  // Each case is an input of the reviewed head's own tests with the strings its guard removed or shortened.
  // None of them may leave under the rebuilt guard, in any form.
  const cases: [string, string, Bag, string[]][] = [
    ["non-$ keys the head removed", "$pageview", { ...PAGEVIEW, gclid: "ABC-CLICK", fbclid: "ZED-CLICK", utm_content: "secret-content", email: "a@b.co", free_text: "hello there", title: "AzmFit - Coach Studio", cta_id: "hero_start" }, ["ABC-CLICK", "ZED-CLICK", "secret-content", "a@b.co", "hello there", "Coach Studio"]],
    ["person blobs and the raw user agent", "$pageview", { ...PAGEVIEW, $set: { email: "a@b.co" }, $set_once: { $initial_referrer: "https://x.example/private" }, $raw_user_agent: "Mozilla/5.0 (private)" }, ["a@b.co", "x.example", "Mozilla"]],
    [
      "session-entry and initial copies",
      "cta_clicked",
      {
        ...CLICK,
        $session_entry_gclid: "SECRETCLICK",
        $session_entry_gad_source: "gad-1",
        $session_entry_utm_source: "newsletter",
        $session_entry_some_future_click_id: "future-x",
        $initial_fbclid: "ZED-CLICK",
        $session_entry_url: "https://azmfit.co/en/?gclid=SECRETCLICK&email=a%40b.co",
        $session_entry_referrer: "https://www.google.com/search?q=my+private+query",
      },
      ["SECRETCLICK", "gad-1", "newsletter", "future-x", "ZED-CLICK", "a%40b.co", "my+private+query", "/search"],
    ],
    [
      "URLs under `$` keys, nested too",
      "$pageview",
      {
        ...PAGEVIEW,
        $current_url: "https://azmfit.co/en/?utm_source=a&email=a%40b.co#top",
        $initial_current_url: "https://azmfit.co/en/?gclid=1",
        $referrer: "https://www.google.com/search?q=my+private+query",
        $pathname: "/en/?email=a%40b.co",
        $some_future_key: { nested: ["https://azmfit.co/ar/?gclid=2"] },
      },
      ["utm_source=a", "a%40b.co", "#top", "gclid", "my+private+query", "/search", "/ar/"],
    ],
  ];
  for (const [label, name, properties, removedByTheHead] of cases) {
    it(label, () => {
      const { out } = build(sdkEvent(name, properties));
      expect(out).not.toBeNull();
      const text = JSON.stringify(out);
      for (const removed of removedByTheHead) expect(text, removed).not.toContain(removed);
    });
  }

  it("what the head let through and the rebuilt guard does not: a `$` key it does not know, at any depth", () => {
    // The head copied unknown `$` keys through a scrubber that stopped at depth 6 (finding P1).
    const { out } = build(sdkEvent("$pageview", { ...PAGEVIEW, $unknown: "free string", $nested: nested(8, "https://azmfit.co/en/?email=a%40b.co") }));
    expect(JSON.stringify(out)).not.toMatch(/free string|a%40b\.co|\$nested|\$unknown/);
  });
});

// ---- Part 3: T-C2c ----------------------------------------------------------------------------

describe("T-C2c: every vector of the contract's `campaign_tag_vectors` (one rule: used as received, or dropped)", () => {
  const vectors = contract.campaign_tag_vectors;

  it("the vectors exist, and the rule's pattern is the one the contract states", () => {
    expect(vectors.valid.length).toBeGreaterThanOrEqual(7);
    expect(vectors.invalid.length).toBeGreaterThanOrEqual(14);
    expect(contract.value_specs.campaign_tag).toContain(PATTERNS.campaign_tag.source);
    expect(contract.campaign_handoff.value_spec).toBe("campaign_tag");
  });

  for (const value of vectors.valid) {
    it(`valid: ${JSON.stringify(value)} is used exactly as received`, () => {
      expect(validSlug(value)).toBe(value);
      expect(matchesSpec("campaign_tag", value)).toBe(true);
      const search = `?utm_source=${encodeURIComponent(value)}&utm_medium=${encodeURIComponent(value)}&utm_campaign=${encodeURIComponent(value)}`;
      expect(readCampaign(search)).toEqual({ utm_source: value, utm_medium: value, utm_campaign: value });
      // On the page view (through the guard) and on the link into the coach app.
      const { out } = build(sdkEvent("$pageview", PAGEVIEW), { campaign: () => readCampaign(search) });
      expect([out?.properties.utm_source, out?.properties.utm_medium, out?.properties.utm_campaign]).toEqual([value, value, value]);
      const link = new URL(coachAppHref("https://app.azmfit.co", "hero_start", search));
      expect([link.searchParams.get("utm_source"), link.searchParams.get("utm_medium"), link.searchParams.get("utm_campaign")]).toEqual([value, value, value]);
    });
  }

  for (const value of vectors.invalid) {
    it(`invalid: ${JSON.stringify(value)} is dropped as it is: never trimmed, never lower-cased`, () => {
      expect(validSlug(value)).toBeUndefined();
      expect(matchesSpec("campaign_tag", value)).toBe(false);
      const search = `?utm_source=${encodeURIComponent(value)}&utm_medium=${encodeURIComponent(value)}&utm_campaign=${encodeURIComponent(value)}`;
      expect(readCampaign(search)).toEqual({});
      const { out } = build(sdkEvent("$pageview", PAGEVIEW), { campaign: () => ({ utm_source: value, utm_medium: value, utm_campaign: value }) });
      expect(Object.keys(out?.properties ?? {}).filter((k) => k.startsWith("utm_"))).toEqual([]);
      // The link falls back to its defaults; no repaired form of the value is in it.
      const link = new URL(coachAppHref("https://app.azmfit.co", "hero_start", search));
      expect(Object.fromEntries(link.searchParams)).toEqual(contract.campaign_handoff.example.expected_on_signup_started);
    });
  }

  it("a value that is not a string is not a tag", () => {
    for (const value of [null, undefined]) expect(validSlug(value)).toBeUndefined();
    for (const value of [1, true, {}, ["landing"]]) expect(matchesSpec("campaign_tag", value)).toBe(false);
  });
});

// ---- Part 4: the helpers of the page -------------------------------------------------------------

describe("readCampaign", () => {
  it("reads only valid utm_source/medium/campaign and drops the rest", () => {
    const c = readCampaign("?utm_source=newsletter&utm_medium=email&utm_campaign=Dec%20Promo&utm_content=x&utm_term=y&gclid=ABC&fbclid=Z&email=a%40b.co");
    expect(c).toEqual({ utm_source: "newsletter", utm_medium: "email" });
    expect(readCampaign("")).toEqual({});
  });
});

describe("referrerDomain", () => {
  it("returns the host only; empty, same-site and unusable referrers are direct", () => {
    expect(referrerDomain("https://www.google.com/search?q=private+words", "azmfit.co")).toBe("www.google.com");
    expect(referrerDomain("https://t.co/abc#frag", "azmfit.co")).toBe("t.co");
    expect(referrerDomain("", "azmfit.co")).toBe("direct");
    expect(referrerDomain("https://azmfit.co/en/", "azmfit.co")).toBe("direct");
    expect(referrerDomain("https://AzmFit.co/en/", "azmfit.co")).toBe("direct");
    expect(referrerDomain("not a url", "azmfit.co")).toBe("direct");
    // A referrer whose host is not a plain host name (an IPv6 literal) is `direct`: the value always passes the spec.
    expect(referrerDomain("http://[::1]:8080/qa", "azmfit.co")).toBe("direct");
    expect(referrerDomain("android-app://com.example.qa/", "azmfit.co")).toBe("com.example.qa");
    for (const referrer of ["https://www.google.com/x", "", "not a url", "http://[::1]/", "https://t.co"]) {
      expect(matchesSpec("domain", referrerDomain(referrer, "azmfit.co")), referrer).toBe(true);
    }
  });
});

describe("isProductionHost / langOf / appVersion", () => {
  it("only the canonical host is production", () => {
    expect(isProductionHost("azmfit.co", "azmfit.co")).toBe(true);
    for (const h of ["www.azmfit.co", "localhost", "127.0.0.1", "azmfit.github.io", "evil-azmfit.co", "azmfit.co.evil.com", ""]) {
      expect(isProductionHost(h, "azmfit.co"), h).toBe(false);
    }
    expect(isProductionHost("azmfit.co", null)).toBe(false);
  });

  it("langOf defaults to en", () => {
    expect(langOf("ar")).toBe("ar");
    expect(langOf("en")).toBe("en");
    expect(langOf("fr")).toBe("en");
    expect(langOf("")).toBe("en");
    expect(langOf(null)).toBe("en");
  });

  it("appVersion: seven lower-case hexadecimal characters, or `dev` (contract `web_app_version`)", () => {
    expect(contract.app_version_by_surface.landing).toBe("web_app_version");
    expect(contract.value_specs.web_app_version).toContain(PATTERNS.web_app_version_sha.source);
    expect(appVersion("0123abc")).toBe("0123abc");
    expect(appVersion("dev")).toBe("dev");
    for (const stamp of [undefined, null, "", "test", "0123ABC", "0123abcd", "012345", "qa-name", 1234567, "0123abc\n"]) expect(appVersion(stamp), String(stamp)).toBe("dev");
  });
});

describe("coachAppHref (contract `campaign_handoff`)", () => {
  const handoff = contract.campaign_handoff;

  it("the contract's two examples: the default visit and an incoming campaign", () => {
    for (const example of [handoff.example, handoff.example_incoming_campaign]) {
      expect(coachAppHref("https://app.azmfit.co", "hero_start", example.incoming_search)).toBe(example.href);
      expect(example.cta_id).toBe("hero_start");
    }
  });

  it("keeps valid incoming utm_* and still records the button", () => {
    const u = new URL(coachAppHref("https://app.azmfit.co", "pricing_tier_2", "?utm_source=newsletter&utm_medium=email&utm_campaign=dec_launch"));
    expect(Object.fromEntries(u.searchParams)).toEqual({
      utm_source: "newsletter",
      utm_medium: "email",
      utm_campaign: "dec_launch",
      landing_cta: "pricing_tier_2",
    });
    expect([...u.searchParams.keys()]).toEqual(handoff.params);
  });

  it("never forwards invalid incoming values or non-campaign params", () => {
    const href = coachAppHref("https://app.azmfit.co", "header_start", "?utm_source=<script>&gclid=ABC&email=a%40b.co&landing_cta=qa");
    expect(href).not.toContain("gclid");
    expect(href).not.toContain("email");
    expect(href).not.toContain("script");
    expect(new URL(href).searchParams.get("utm_source")).toBe(handoff.defaults.utm_source);
    expect(new URL(href).searchParams.get("landing_cta")).toBe("header_start");
  });
});

describe("the catalogue cannot name personal data", () => {
  it("no declared property name could carry personal data", () => {
    const banned = /name|email|phone|message|body|text|note|weight|food|exercise|user_id|client_id|coach_id|ip|url|query|search/i;
    const keys = Object.values(EVENT_SCHEMA).flatMap((def) => [...Object.keys(def.required), ...Object.keys("optional" in def ? def.optional : {})]);
    expect(keys.length).toBeGreaterThan(5);
    expect(keys.filter((k) => banned.test(k))).toEqual([]);
  });
});
