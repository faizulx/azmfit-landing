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
import { CTA_DESTINATIONS, CTA_IDS, EVENTS } from "./events";
import { sanitizeProperties } from "./sanitize";

function page(html: string, lang = "en", url = "https://azmfit.co/en/") {
  window.history.replaceState({}, "", new URL(url).pathname + new URL(url).search);
  document.documentElement.lang = lang;
  document.body.innerHTML = html;
}

let dispose: () => void = () => undefined;
const start = () => {
  dispose = initLandingAnalytics(window);
};
afterEach(() => dispose());

beforeEach(() => {
  init.mockReset();
  capture.mockReset();
  register.mockReset();
  page("");
});

describe("initLandingAnalytics: privacy configuration", () => {
  it("is cookieless, replay-free, autocapture-free, DNT-respecting", () => {
    start();
    expect(init).toHaveBeenCalledTimes(1);
    const [key, cfg] = init.mock.calls[0];
    expect(typeof key).toBe("string");
    expect(cfg).toMatchObject({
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
    expect(cfg.api_host).toBe("https://eu.i.posthog.com");
  });

  it("routes every event through the sanitiser", () => {
    start();
    const cfg = init.mock.calls[0][1];
    const out = cfg.before_send({
      event: "$pageview",
      properties: { route: "/en/", gclid: "ABC", $current_url: "https://azmfit.co/en/?x=1" },
    });
    expect(out.properties).toEqual({ route: "/en/", $current_url: "https://azmfit.co/en/" });
  });

  it("never throws into the page when the SDK throws", () => {
    init.mockImplementation(() => {
      throw new Error("sdk");
    });
    expect(() => initLandingAnalytics(window)).not.toThrow();
  });
});

describe("standard properties", () => {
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

  it("Arabic pages report ar", () => {
    expect(standardProps("azmfit.co", "ar").app_language).toBe("ar");
  });

  it("registers the standard properties at init (jsdom host is not production)", () => {
    start();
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
    capturePageview(window);
    expect(capture).toHaveBeenCalledTimes(1);
    expect(capture).toHaveBeenCalledWith(EVENTS.pageview, {
      route: "/en/",
      lang: "en",
      referrer_domain: "direct",
      utm_source: "newsletter",
    });
  });

  it("fires exactly once per init", () => {
    start();
    expect(capture.mock.calls.filter((c) => c[0] === EVENTS.pageview)).toHaveLength(1);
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
    document.getElementById(id)!.dispatchEvent(ev);
    onCtaClick(ev, window);
  }

  it("captures cta_id, destination and lang for a click on a child of the link", () => {
    page(html, "ar", "https://azmfit.co/ar/");
    click("inner");
    expect(capture).toHaveBeenCalledWith(EVENTS.cta_clicked, {
      cta_id: "header_start",
      destination: "coach_app",
      lang: "ar",
    });
  });

  it("ignores elements without data-cta and unknown ids or destinations", () => {
    page(html);
    click("c");
    click("d");
    click("e");
    expect(capture).not.toHaveBeenCalled();
  });

  it("an anchor-only CTA reports pricing_anchor", () => {
    page(html);
    click("b");
    expect(capture).toHaveBeenCalledWith(EVENTS.cta_clicked, expect.objectContaining({ destination: "pricing_anchor" }));
  });

  it("the click listener installed by init fires once per click", () => {
    page(html);
    start();
    capture.mockClear();
    document.getElementById("a")!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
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
    expect(ids.length).toBe(CTA_IDS.length - 3 + 0);
  });

  it("sanitiser output of a realistic posthog payload contains nothing outside the allow-list", () => {
    const out = sanitizeProperties({
      $lib: "web",
      $current_url: "https://azmfit.co/en/?utm_source=a",
      $referrer: "https://www.google.com/search?q=x",
      route: "/en/",
      gclid: "x",
      utm_source: "a",
    });
    const nonDollar = Object.keys(out).filter((k) => !k.startsWith("$"));
    expect(nonDollar.sort()).toEqual(["route", "utm_source"]);
  });
});
