import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const { init, capture, register } = vi.hoisted(() => ({
  init: vi.fn(),
  capture: vi.fn(),
  register: vi.fn(),
}));
vi.mock("posthog-js", () => ({ default: { init, capture, register } }));

import {
  capturePageview,
  decorateCoachAppLinks,
  initLandingAnalytics,
  onCtaClick,
  standardProps,
} from "./client";
import { CTA_DESTINATIONS, CTA_IDS, EVENTS } from "./catalogue";
import { productionHostsOf, readAnalyticsConfig } from "./config";
import { resetReportedAnalyticsErrors } from "./report";

const sentryCapture = vi.fn();

function page(html: string, lang = "en", url = "https://azmfit.co/en/") {
  window.history.replaceState({}, "", new URL(url).pathname + new URL(url).search);
  document.documentElement.lang = lang;
  document.body.innerHTML = html;
}

let dispose: () => void = () => undefined;
const start = () => {
  dispose = initLandingAnalytics(window);
};
afterEach(() => {
  dispose();
  dispose = () => undefined;
  vi.unstubAllEnvs();
});

beforeEach(() => {
  init.mockReset();
  capture.mockReset();
  register.mockReset();
  sentryCapture.mockReset();
  resetReportedAnalyticsErrors();
  window.Sentry = { captureException: sentryCapture };
  page("");
});

describe("configuration (nothing inlined: key and host come from the build environment)", () => {
  it("reads key, host and the production hosts (from Astro's `site`)", () => {
    expect(readAnalyticsConfig()).toEqual({
      posthogKey: "phc_test_key",
      posthogHost: "https://ph.example",
      productionHosts: ["azmfit.co", "www.azmfit.co"],
    });
    expect(productionHostsOf("https://www.example.org/")).toEqual(["example.org", "www.example.org"]);
    expect(productionHostsOf(undefined)).toEqual([]);
    expect(productionHostsOf("not a url")).toEqual([]);
  });

  it("without a key analytics never starts: no init, no capture, no report; links are still tagged", () => {
    vi.stubEnv("PUBLIC_POSTHOG_KEY", "");
    page('<a id="a" data-cta="hero_start" data-cta-destination="coach_app" href="https://app.azmfit.co">x</a>');
    start();
    capturePageview(window);
    document.getElementById("a")!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(init).not.toHaveBeenCalled();
    expect(capture).not.toHaveBeenCalled();
    expect(sentryCapture).not.toHaveBeenCalled();
    expect((document.getElementById("a") as HTMLAnchorElement).href).toContain("landing_cta=hero_start");
  });

  it("a key without a host does not start and says so in Sentry", () => {
    vi.stubEnv("PUBLIC_POSTHOG_HOST", "");
    start();
    expect(init).not.toHaveBeenCalled();
    expect(sentryCapture).toHaveBeenCalledTimes(1);
    expect(sentryCapture.mock.calls[0][1]).toEqual({ tags: { area: "analytics", analytics_op: "config" } });
  });
});

describe("initLandingAnalytics: privacy configuration", () => {
  it("is cookieless, replay-free, autocapture-free, DNT-respecting", () => {
    start();
    expect(init).toHaveBeenCalledTimes(1);
    const [key, cfg] = init.mock.calls[0];
    expect(key).toBe("phc_test_key");
    expect(cfg).toMatchObject({
      api_host: "https://ph.example",
      persistence: "memory",
      person_profiles: "identified_only",
      autocapture: false,
      capture_pageview: false,
      capture_pageleave: false,
      disable_session_recording: true,
      disable_surveys: true,
      respect_dnt: true,
      advanced_disable_flags: true,
      disable_external_dependency_loading: true,
      capture_dead_clicks: false,
      rageclick: false,
    });
  });

  it("routes every event through the guard", () => {
    start();
    const cfg = init.mock.calls[0][1];
    const out = cfg.before_send({
      event: "$pageview",
      properties: { route: "/en/", gclid: "ABC", title: "AzmFit", $current_url: "https://azmfit.co/en/?x=1", $session_entry_gclid: "ABC" },
    });
    expect(out.properties).toEqual({ route: "/en/", $current_url: "https://azmfit.co/en/" });
    expect(cfg.before_send(null)).toBeNull();
  });
});

describe("failure isolation (standards S6): an SDK failure never reaches the page and goes to Sentry", () => {
  const boom = () => {
    throw new Error("sdk down");
  };

  it("init failure: nothing thrown, reported once, later captures are no-ops", () => {
    init.mockImplementation(boom);
    expect(() => start()).not.toThrow();
    expect(sentryCapture).toHaveBeenCalledTimes(1);
    expect(sentryCapture.mock.calls[0][1]).toEqual({ tags: { area: "analytics", analytics_op: "init" } });
    capturePageview(window);
    expect(capture).not.toHaveBeenCalled();
  });

  it("capture failure: a click still works, reported once per event with no properties", () => {
    page('<a id="a" data-cta="hero_start" data-cta-destination="coach_app" href="https://app.azmfit.co">x</a>');
    start();
    capture.mockImplementation(boom);
    const click = () => document.getElementById("a")!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(click).not.toThrow();
    expect(click).not.toThrow();
    expect(sentryCapture.mock.calls.map((c) => c[1])).toEqual([
      { tags: { area: "analytics", analytics_op: "capture", analytics_detail: "cta_clicked" } },
    ]);
    expect(JSON.stringify(sentryCapture.mock.calls)).not.toContain("hero_start");
  });

  it("a guard that throws drops the event (fail closed) and reports it", () => {
    start();
    const cfg = init.mock.calls[0][1];
    const hostile = { event: "$pageview" } as { event: string; properties?: unknown };
    Object.defineProperty(hostile, "properties", {
      get() {
        throw new Error("exploding getter");
      },
    });
    expect(cfg.before_send(hostile)).toBeNull();
    expect(sentryCapture.mock.calls[0][1]).toEqual({ tags: { area: "analytics", analytics_op: "before_send" } });
  });

  it("a blocked or failing Sentry does not break the page either", () => {
    init.mockImplementation(boom);
    window.Sentry = undefined;
    expect(() => start()).not.toThrow();
    resetReportedAnalyticsErrors();
    window.Sentry = { captureException: boom };
    expect(() => start()).not.toThrow();
  });
});

describe("standard properties (derived once per page load)", () => {
  it("production host => is_internal false; any other host => true", () => {
    expect(standardProps("azmfit.co", "en")).toEqual({
      platform: "landing",
      app_version: "test",
      is_internal: false,
      app_language: "en",
    });
    expect(standardProps("www.azmfit.co", "en").is_internal).toBe(false);
    for (const host of ["localhost", "127.0.0.1", "azmfit.github.io"]) {
      expect(standardProps(host, "en").is_internal).toBe(true);
    }
  });

  it("with no `site` configured every host is internal (never inflate real numbers)", () => {
    vi.stubEnv("SITE", "");
    expect(standardProps("azmfit.co", "en").is_internal).toBe(true);
  });

  it("Arabic pages report ar", () => {
    expect(standardProps("azmfit.co", "ar").app_language).toBe("ar");
  });

  it("registers the standard properties once at init", () => {
    start();
    expect(register).toHaveBeenCalledTimes(1);
    expect(register).toHaveBeenCalledWith({
      platform: "landing",
      app_version: "test",
      is_internal: false,
      app_language: "en",
    });
  });
});

describe("E1 $pageview", () => {
  it("sends template route, lang, referrer domain and valid campaign tags only", () => {
    page("", "en", "https://azmfit.co/en/?utm_source=newsletter&utm_campaign=Bad%20One&gclid=ABC&email=a%40b.co");
    start();
    expect(capture).toHaveBeenCalledTimes(1);
    expect(capture).toHaveBeenCalledWith(EVENTS.$pageview, {
      route: "/en/",
      lang: "en",
      referrer_domain: "direct",
      utm_source: "newsletter",
    });
    expect(sentryCapture).not.toHaveBeenCalled();
  });

  it("fires exactly once per init", () => {
    start();
    expect(capture.mock.calls.filter((c) => c[0] === EVENTS.$pageview)).toHaveLength(1);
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
    onCtaClick(ev, window);
  }

  it("captures cta_id, destination and lang for a click on a child of the link", () => {
    page(html, "ar", "https://azmfit.co/ar/");
    start();
    capture.mockClear();
    click("inner");
    expect(capture).toHaveBeenCalledWith(EVENTS.cta_clicked, {
      cta_id: "header_start",
      destination: "coach_app",
      lang: "ar",
    });
  });

  it("ignores elements without data-cta and unknown ids or destinations", () => {
    page(html);
    start();
    capture.mockClear();
    click("c");
    click("d");
    click("e");
    expect(capture).not.toHaveBeenCalled();
  });

  it("an anchor-only CTA reports pricing_anchor", () => {
    page(html);
    start();
    capture.mockClear();
    click("b");
    expect(capture).toHaveBeenCalledWith(EVENTS.cta_clicked, expect.objectContaining({ destination: "pricing_anchor" }));
  });

  it("the click listener installed by init fires once per click, and stops after dispose", () => {
    page(html);
    start();
    capture.mockClear();
    const fire = () => document.getElementById("a")!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    fire();
    expect(capture).toHaveBeenCalledTimes(1);
    dispose();
    fire();
    expect(capture).toHaveBeenCalledTimes(1);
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
    const a = new URL((document.getElementById("a") as HTMLAnchorElement).href);
    expect(a.searchParams.get("utm_source")).toBe("landing");
    expect(a.searchParams.get("landing_cta")).toBe("hero_start");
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
