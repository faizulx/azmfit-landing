// The capture seam with the SDK replaced by a double (ADR-0001 D3, D5, D6):
//   T-P1h  the options passed to `init` are the contract's `sdk_config`;
//   T-L1   every case of `is_internal_vectors.landing_hosts`;
//   and the seam's own behaviour: configuration, failure isolation, the capture
//   outcome, E1 and E3 at the SDK boundary, link tagging.
// What leaves the browser is asserted on the real SDK in
// realSdk.integration.test.ts; the guard's rules are in sanitize.test.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const sdk = vi.hoisted(() => ({
  init: vi.fn(),
  capture: vi.fn(),
  // Not part of the seam. It is on the double so that a call would be seen.
  register: vi.fn(),
}));
vi.mock("posthog-js", () => ({ default: sdk }));

import contract from "./taxonomy.contract.json";
import { capturePageview, captureEvent, decorateCoachAppLinks, initLandingAnalytics, onCtaClick, standardProps } from "./client";
import { CTA_DESTINATIONS, CTA_IDS, EVENTS } from "./catalogue";
import { canonicalHostOf, readAnalyticsConfig } from "./config";
import { resetReportedAnalyticsErrors } from "./report";
import { TEST_APP_VERSION } from "./testing/buildStamp";

const sentry = { captureMessage: vi.fn(), captureException: vi.fn() };
const SDK_CONFIG = contract.sdk_properties.sdk_config;
const MARKER = "qa-marker https://example.invalid/clients/qa-name?email=qa@example.invalid";

/** The tags of each report that reached the Sentry double, in order. */
const reports = (): Record<string, string>[] => sentry.captureMessage.mock.calls.map((call) => (call[1] as { tags: Record<string, string> }).tags);
const report = (op: string, code: string, detail?: string): Record<string, string> => ({
  area: "analytics",
  analytics_op: op,
  analytics_code: code,
  ...(detail === undefined ? {} : { analytics_detail: detail }),
});
const boom = (): never => {
  throw new Error(MARKER);
};

function page(html: string, lang = "en", url = "https://azmfit.co/en/") {
  window.history.replaceState({}, "", new URL(url).pathname + new URL(url).search);
  document.documentElement.lang = lang;
  document.body.innerHTML = html;
}

let dispose: () => void = () => undefined;
const start = () => {
  dispose = initLandingAnalytics(window);
};
/** The options the seam passed to `init`. */
const initOptions = (): Record<string, unknown> => sdk.init.mock.calls[0][1] as Record<string, unknown>;

afterEach(() => {
  dispose();
  dispose = () => undefined;
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

beforeEach(() => {
  sdk.init.mockReset();
  sdk.register.mockReset();
  sdk.capture.mockReset();
  // The SDK returns the event it accepted.
  sdk.capture.mockImplementation((event: string, properties: Record<string, unknown>) => ({ event, properties }));
  sentry.captureMessage.mockReset();
  sentry.captureException.mockReset();
  resetReportedAnalyticsErrors();
  window.Sentry = sentry;
  page("");
});

describe("configuration (nothing inlined: key and host come from the build environment)", () => {
  it("reads key, host and the canonical host (from Astro's `site`)", () => {
    expect(readAnalyticsConfig()).toEqual({
      posthogKey: "phc_test_key",
      posthogHost: "https://ph.example",
      productionHost: "azmfit.co",
    });
  });

  it("the canonical host is the host of `site` exactly as it is named: no `www.` variant is derived", () => {
    expect(canonicalHostOf("https://azmfit.co")).toBe("azmfit.co");
    expect(canonicalHostOf("https://AzmFit.co/en/")).toBe("azmfit.co");
    expect(canonicalHostOf("https://www.example.org/")).toBe("www.example.org");
    expect(canonicalHostOf(undefined)).toBeNull();
    expect(canonicalHostOf("")).toBeNull();
    expect(canonicalHostOf("not a url")).toBeNull();
  });

  it("without a key analytics never starts: no init, no capture, no report; links are still tagged", () => {
    vi.stubEnv("PUBLIC_POSTHOG_KEY", "");
    page('<a id="a" data-cta="hero_start" data-cta-destination="coach_app" href="https://app.azmfit.co">x</a>');
    start();
    expect(capturePageview(window)).toBe("disabled");
    document.getElementById("a")!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(sdk.init).not.toHaveBeenCalled();
    expect(sdk.capture).not.toHaveBeenCalled();
    expect(sentry.captureMessage).not.toHaveBeenCalled();
    expect(sentry.captureException).not.toHaveBeenCalled();
    expect((document.getElementById("a") as HTMLAnchorElement).href).toContain("landing_cta=hero_start");
  });

  it("a key without a host does not start and says so with a code", () => {
    vi.stubEnv("PUBLIC_POSTHOG_HOST", "");
    start();
    expect(sdk.init).not.toHaveBeenCalled();
    expect(reports()).toEqual([report("config", "config_host_missing")]);
    expect(sentry.captureException).not.toHaveBeenCalled();
  });
});

describe("T-P1h: the options passed to `init` are the contract's `sdk_config`", () => {
  const { sdk_methods_called_by_the_seam: methods, sdk_read_only_methods_called_by_the_seam: readOnly, ...landingOptions } = SDK_CONFIG.landing;

  it("every off switch is set, at the value the contract shows", () => {
    start();
    expect(sdk.init).toHaveBeenCalledTimes(1);
    const options = initOptions();
    expect(Object.keys(SDK_CONFIG.off_switches).length).toBeGreaterThanOrEqual(13);
    for (const [key, value] of Object.entries(SDK_CONFIG.off_switches)) expect([key, options[key]]).toEqual([key, value]);
  });

  it("the surface's own options are set as the contract shows: memory persistence, no SDK page view, DNT respected", () => {
    start();
    const options = initOptions();
    expect(Object.keys(landingOptions).sort()).toEqual(["capture_exceptions", "capture_pageleave", "capture_pageview", "persistence", "person_profiles", "respect_dnt"]);
    for (const [key, value] of Object.entries(landingOptions)) expect([key, options[key]]).toEqual([key, value]);
  });

  it("nothing else is passed: the project key, the configured host, the two blocks and the guard", () => {
    start();
    const [key, options] = sdk.init.mock.calls[0] as [string, Record<string, unknown>];
    expect(key).toBe("phc_test_key");
    expect(options.api_host).toBe("https://ph.example");
    expect(typeof options.before_send).toBe("function");
    // No option that names a second host, another capture path, a transport or a loader can be among them.
    expect(Object.keys(options).sort()).toEqual(["api_host", "before_send", ...Object.keys(SDK_CONFIG.off_switches), ...Object.keys(landingOptions)].sort());
  });

  it("the seam calls `init` and `capture` and no other SDK method: nothing is registered", () => {
    expect([methods, readOnly]).toEqual([["init", "capture"], []]);
    page('<a id="a" data-cta="hero_start" data-cta-destination="coach_app" href="https://app.azmfit.co">x</a>');
    start();
    document.getElementById("a")!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    expect(sdk.init).toHaveBeenCalledTimes(1);
    expect(sdk.capture).toHaveBeenCalledTimes(2);
    expect(sdk.register).not.toHaveBeenCalled();
    // A call of a method the double does not have would have thrown and been reported.
    expect(reports()).toEqual([]);
  });
});

describe("failure isolation (standards S6): an SDK failure never reaches the page and is reported with a code", () => {
  it("init failure: nothing thrown, reported once, later captures are no-ops", () => {
    sdk.init.mockImplementation(boom);
    expect(() => start()).not.toThrow();
    expect(reports()).toEqual([report("init", "sdk_threw")]);
    expect(capturePageview(window)).toBe("disabled");
    expect(sdk.capture).not.toHaveBeenCalled();
  });

  it("capture failure: a click still works, the outcome is `failed`, reported once", () => {
    page('<a id="a" data-cta="hero_start" data-cta-destination="coach_app" href="https://app.azmfit.co">x</a>');
    start();
    sdk.capture.mockImplementation(() => {
      throw new TypeError(MARKER);
    });
    const click = () => document.getElementById("a")!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    expect(click).not.toThrow();
    expect(click).not.toThrow();
    expect(capturePageview(window)).toBe("failed");
    // The class name is on the closed list, so it is named. Nothing else of the error is.
    expect(reports()).toEqual([report("capture", "sdk_threw", "err_typeerror")]);
  });

  it("a guard that throws drops the event (fail closed) and reports it", () => {
    start();
    const guard = initOptions().before_send as (event: unknown) => unknown;
    const hostile = { event: EVENTS.$pageview, uuid: "0f8fad5b-d9cb-469f-a165-70867728950e", timestamp: new Date() };
    Object.defineProperty(hostile, "properties", {
      get() {
        throw new Error(MARKER);
      },
    });
    expect(guard(hostile)).toBeNull();
    expect(reports()).toEqual([report("before_send", "guard_failed")]);
  });

  it("tagging the links fails: nothing thrown, reported, analytics still starts", () => {
    vi.spyOn(document, "querySelectorAll").mockImplementation(boom);
    expect(() => start()).not.toThrow();
    expect(reports()).toEqual([report("init", "unknown")]);
    expect(sdk.init).toHaveBeenCalledTimes(1);
  });

  it("a blocked or failing Sentry does not break the page either", () => {
    sdk.init.mockImplementation(boom);
    window.Sentry = undefined;
    expect(() => start()).not.toThrow();
    resetReportedAnalyticsErrors();
    window.Sentry = { captureMessage: boom };
    expect(() => start()).not.toThrow();
  });

  it("nothing of a caught error reaches Sentry: no exception object, no message", () => {
    sdk.init.mockImplementation(boom);
    start();
    expect(sentry.captureException).not.toHaveBeenCalled();
    expect(JSON.stringify(sentry.captureMessage.mock.calls)).not.toContain("qa");
  });
});

describe("the capture outcome (ADR D5; contract `capture_outcomes`)", () => {
  it("is one of the contract's four values, decided from what the SDK returned", () => {
    expect(Object.keys(contract.capture_outcomes.values)).toEqual(["accepted", "not_accepted", "failed", "disabled"]);
    expect(capturePageview(window)).toBe("disabled");
    start();
    expect(capturePageview(window)).toBe("accepted");
    sdk.capture.mockImplementation(() => undefined);
    expect(capturePageview(window)).toBe("not_accepted");
    sdk.capture.mockImplementation(boom);
    expect(capturePageview(window)).toBe("failed");
  });

  it("`not_accepted` is reported once per page load, whatever the reason and however often it happens", () => {
    sdk.capture.mockImplementation(() => undefined);
    page('<a id="a" data-cta="hero_start" data-cta-destination="coach_app" href="https://app.azmfit.co">x</a>');
    start();
    const click = new MouseEvent("click", { bubbles: true });
    Object.defineProperty(click, "target", { value: document.getElementById("a") });
    expect(onCtaClick(click, window)).toBe("not_accepted");
    expect(onCtaClick(click, window)).toBe("not_accepted");
    expect(reports()).toEqual([report("capture", "capture_not_accepted")]);
  });

  it("a click that is not a CTA has no outcome", () => {
    page('<a id="c" href="https://example.com">not a cta</a>');
    start();
    const click = new MouseEvent("click", { bubbles: true });
    Object.defineProperty(click, "target", { value: document.getElementById("c") });
    expect(onCtaClick(click, window)).toBeNull();
  });
});

describe("a property our own code passes that the catalogue does not declare for the event", () => {
  // The types forbid it at a call site. These calls pass what the types forbid, the way a spread object could.
  type LooseCapture = (event: string, props: Record<string, unknown>) => string;
  const loose = captureEvent as LooseCapture;

  it("is left out before the SDK is called, and reported once per event with the event name: never the key, never the value", () => {
    start();
    sdk.capture.mockClear();
    expect(loose(EVENTS.cta_clicked, { cta_id: "hero_start", destination: "coach_app", lang: "en", label: MARKER, route: "/en/" })).toBe("accepted");
    expect(loose(EVENTS.cta_clicked, { cta_id: "hero_start", destination: "coach_app", lang: "en", label: MARKER })).toBe("accepted");
    expect(sdk.capture.mock.calls).toEqual([
      [EVENTS.cta_clicked, { cta_id: "hero_start", destination: "coach_app", lang: "en" }],
      [EVENTS.cta_clicked, { cta_id: "hero_start", destination: "coach_app", lang: "en" }],
    ]);
    expect(reports()).toEqual([report("schema_violation", "unknown_property", EVENTS.cta_clicked)]);
    expect(JSON.stringify(sentry.captureMessage.mock.calls)).not.toContain("qa");
  });

  it("a campaign tag is not a property a caller may pass: the guard writes it from the page", () => {
    start();
    sdk.capture.mockClear();
    loose(EVENTS.$pageview, { route: "/en/", lang: "en", referrer_domain: "direct", utm_source: "partner", landing_cta: "hero_start" });
    expect(sdk.capture.mock.calls).toEqual([[EVENTS.$pageview, { route: "/en/", lang: "en", referrer_domain: "direct" }]]);
    expect(reports()).toEqual([report("schema_violation", "unknown_property", EVENTS.$pageview)]);
  });
});

describe("T-L1: only the canonical host is real traffic (ADR D6, R-f; contract `is_internal_vectors.landing_hosts`)", () => {
  const vectors = contract.is_internal_vectors.landing_hosts;

  it("the vectors name the site of this repo and hold the `www.` case", () => {
    expect(vectors.site).toBe(import.meta.env.SITE);
    expect(vectors.cases.length).toBeGreaterThanOrEqual(6);
    expect(vectors.cases).toContainEqual({ host: "www.azmfit.co", expected: true });
    expect(vectors.cases.filter((c) => !c.expected)).toEqual([{ host: "azmfit.co", expected: false }]);
  });

  for (const { host, expected } of vectors.cases) {
    it(`${host} => is_internal ${String(expected)}`, () => {
      vi.stubEnv("SITE", vectors.site);
      expect(standardProps(host, "en").is_internal).toBe(expected);
    });
  }

  it("with no `site` configured every host is internal (unknown means internal)", () => {
    vi.stubEnv("SITE", "");
    for (const { host } of vectors.cases) expect(standardProps(host, "en").is_internal, host).toBe(true);
  });

  it("a `site` on `www.` makes that host the only real one: the bare host is then internal", () => {
    vi.stubEnv("SITE", "https://www.azmfit.co");
    expect(standardProps("www.azmfit.co", "en").is_internal).toBe(false);
    expect(standardProps("azmfit.co", "en").is_internal).toBe(true);
  });
});

describe("standard properties (derived once per page load, held in memory)", () => {
  it("the four values of a page on the canonical host", () => {
    expect(standardProps("azmfit.co", "en")).toEqual({
      platform: "landing",
      app_version: TEST_APP_VERSION,
      is_internal: false,
      app_language: "en",
    });
  });

  it("Arabic pages report ar", () => {
    expect(standardProps("azmfit.co", "ar").app_language).toBe("ar");
  });

  it("a build without a stamp, or with one that is not a short commit SHA, reports `dev`", () => {
    vi.stubGlobal("__APP_VERSION__", undefined);
    expect(standardProps("azmfit.co", "en").app_version).toBe("dev");
    vi.stubGlobal("__APP_VERSION__", "qa-stamp");
    expect(standardProps("azmfit.co", "en").app_version).toBe("dev");
    vi.unstubAllGlobals();
    expect(standardProps("azmfit.co", "en").app_version).toBe(TEST_APP_VERSION);
  });
});

describe("E1 $pageview", () => {
  it("is captured once by init, with the route, the language and the referrer domain; the caller passes no campaign tag", () => {
    page("", "en", "https://azmfit.co/en/?utm_source=newsletter&utm_campaign=Bad%20One&gclid=ABC&email=a%40b.co");
    start();
    expect(sdk.capture).toHaveBeenCalledTimes(1);
    expect(sdk.capture).toHaveBeenCalledWith(EVENTS.$pageview, { route: "/en/", lang: "en", referrer_domain: "direct" });
    expect(reports()).toEqual([]);
  });

  it("a path that is not a page of the site is captured as the placeholder", () => {
    page("", "en", "https://azmfit.co/clients/qa-name");
    start();
    expect(sdk.capture).toHaveBeenCalledWith(EVENTS.$pageview, { route: "/other", lang: "en", referrer_domain: "direct" });
  });
});

describe("E3 cta_clicked", () => {
  const html = `
    <header><a id="a" data-cta="header_start" data-cta-destination="coach_app" href="https://app.azmfit.co"><span id="inner">Login</span></a></header>
    <a id="b" data-cta="hero_pricing" data-cta-destination="pricing_anchor" href="#pricing">Pricing</a>
    <a id="c" href="https://example.com">not a cta</a>
    <a id="d" data-cta="made_up" data-cta-destination="coach_app" href="/">bad id</a>
    <a id="e" data-cta="hero_start" data-cta-destination="nowhere" href="/">bad destination</a>`;

  function click(id: string) {
    const ev = new MouseEvent("click", { bubbles: true });
    Object.defineProperty(ev, "target", { value: document.getElementById(id) });
    return onCtaClick(ev, window);
  }

  it("captures cta_id, destination and lang for a click on a child of the link", () => {
    page(html, "ar", "https://azmfit.co/ar/");
    start();
    sdk.capture.mockClear();
    expect(click("inner")).toBe("accepted");
    expect(sdk.capture).toHaveBeenCalledWith(EVENTS.cta_clicked, {
      cta_id: "header_start",
      destination: "coach_app",
      lang: "ar",
    });
  });

  it("ignores elements without data-cta and unknown ids or destinations", () => {
    page(html);
    start();
    sdk.capture.mockClear();
    expect([click("c"), click("d"), click("e")]).toEqual([null, null, null]);
    expect(sdk.capture).not.toHaveBeenCalled();
  });

  it("an anchor-only CTA reports pricing_anchor", () => {
    page(html);
    start();
    sdk.capture.mockClear();
    click("b");
    expect(sdk.capture).toHaveBeenCalledWith(EVENTS.cta_clicked, expect.objectContaining({ destination: "pricing_anchor" }));
  });

  it("the click listener installed by init fires once per click, and stops after dispose", () => {
    page(html);
    start();
    sdk.capture.mockClear();
    const fire = () => document.getElementById("b")!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    fire();
    expect(sdk.capture).toHaveBeenCalledTimes(1);
    dispose();
    fire();
    expect(sdk.capture).toHaveBeenCalledTimes(1);
  });
});

describe("coach app link decoration", () => {
  it("adds campaign tags to coach_app CTAs only", () => {
    page(
      `<a id="a" data-cta="hero_start" data-cta-destination="coach_app" href="https://app.azmfit.co">x</a>
       <a id="b" data-cta="clients_app_store" data-cta-destination="app_store" href="https://apps.apple.com/x">y</a>`,
      "en",
      "https://azmfit.co/en/",
    );
    decorateCoachAppLinks(document, "");
    expect((document.getElementById("a") as HTMLAnchorElement).href).toBe(contract.campaign_handoff.example.href);
    expect((document.getElementById("b") as HTMLAnchorElement).href).toBe("https://apps.apple.com/x");
  });
});

describe("catalogue <-> templates stay in sync", () => {
  const dir = join(__dirname, "..", "components");
  const source = readdirSync(dir)
    .filter((f) => f.endsWith(".astro"))
    .map((f) => readFileSync(join(dir, f), "utf8"))
    .join("\n");

  it("every catalogue CTA id is wired in a component (pricing tiers via the loop)", () => {
    for (const id of CTA_IDS) {
      if (id.startsWith("pricing_tier_")) continue;
      expect(source, id).toContain(`data-cta="${id}"`);
    }
    expect(source).toContain("data-cta={`pricing_tier_${index + 1}`}");
  });

  it("every data-cta in templates is a known id and every destination is known", () => {
    const ids = [...source.matchAll(/data-cta="([a-z_0-9]+)"/g)].map((m) => m[1]);
    for (const id of ids) expect(CTA_IDS as readonly string[]).toContain(id);
    const dests = [...source.matchAll(/data-cta-destination="([a-z_]+)"/g)].map((m) => m[1]);
    for (const d of dests) expect(CTA_DESTINATIONS as readonly string[]).toContain(d);
    const pricingTiers = CTA_IDS.filter((id) => id.startsWith("pricing_tier_")).length;
    expect(ids.length).toBe(CTA_IDS.length - pricingTiers);
  });
});
