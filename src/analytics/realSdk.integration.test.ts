// Integration test of the wiring with the REAL posthog-js (no SDK mock): what
// leaves the page after `initLandingAnalytics` on a campaign URL that also
// carries a click id and an e-mail address. Only the network is stubbed.
//
// It exists because the unit tests mock the SDK, and the SDK adds properties of
// its own (`title`, `$session_entry_gclid`, ...) that only show up here.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import posthog from "posthog-js";
import { EVENTS, EVENT_SCHEMA, STANDARD_PROPERTY_KEYS, TRANSPORT_PROPERTY_KEYS, eventDef, propSpec } from "./catalogue";
import { initLandingAnalytics } from "./client";
import { resetReportedAnalyticsErrors } from "./report";

interface Sent {
  event: string;
  properties: Record<string, unknown>;
  $set?: unknown;
  $set_once?: unknown;
}

const sent: Sent[] = [];
const sentryCapture = vi.fn();
const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
let dispose: () => void = () => undefined;

const SECRETS = /SECRETCLICK|a%40b|a@b\.co|private|\?/;

beforeAll(async () => {
  vi.stubGlobal("fetch", fetchMock);
  resetReportedAnalyticsErrors();
  window.Sentry = { captureException: sentryCapture };
  window.history.replaceState({}, "", "/en/?utm_source=newsletter&utm_content=private&gclid=SECRETCLICK&email=a%40b.co#pricing");
  document.documentElement.lang = "en";
  document.title = "AzmFit";
  document.body.innerHTML = `
    <a id="start" data-cta="hero_start" data-cta-destination="coach_app" href="https://app.azmfit.co"><span id="label">Start</span></a>
    <a id="pricing" data-cta="hero_pricing" data-cta-destination="pricing_anchor" href="#pricing">Pricing</a>
    <a id="plain" href="https://example.com">not a cta</a>`;
  dispose = initLandingAnalytics(window);
  posthog.on("eventCaptured", (e: Sent) => sent.push(e));
  for (const id of ["label", "pricing", "plain"]) {
    document.getElementById(id)!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  }
  await new Promise((resolve) => setTimeout(resolve, 50));
});

afterAll(() => {
  dispose();
  vi.unstubAllGlobals();
});

const named = (name: string) => sent.filter((e) => e.event === name);

describe("real posthog-js: what the landing page sends", () => {
  it("emits one cta_clicked per CTA click with the catalogue's properties, and nothing for a plain link", () => {
    // The page view is captured inside init, before a listener can be attached;
    // the mocked-SDK test (client.test.ts, "E1 $pageview") covers its payload.
    const clicks = named(EVENTS.cta_clicked);
    expect(clicks.map((e) => [e.properties.cta_id, e.properties.destination, e.properties.lang])).toEqual([
      ["hero_start", "coach_app", "en"],
      ["hero_pricing", "pricing_anchor", "en"],
    ]);
    expect(sent.map((e) => e.event).filter((n) => !(n in EVENT_SCHEMA))).toEqual([]);
  });

  it("every event carries the four standard properties, derived once", () => {
    expect(sent.length).toBeGreaterThan(0);
    for (const e of sent) {
      expect(e.properties).toMatchObject({ platform: "landing", app_version: "test", is_internal: false, app_language: "en" });
    }
  });

  it("only catalogued non-$ properties leave: no document title, click id or campaign copy", () => {
    for (const e of sent) {
      const def = eventDef(e.event);
      const allowed = (key: string) =>
        (STANDARD_PROPERTY_KEYS as readonly string[]).includes(key) ||
        TRANSPORT_PROPERTY_KEYS.includes(key) ||
        (def !== undefined && propSpec(def, key) !== undefined);
      const extra = Object.keys(e.properties).filter((k) => !k.startsWith("$") && !allowed(k));
      expect(extra, e.event).toEqual([]);
    }
  });

  it("no query string, click id or e-mail in any value of any event, at any depth", () => {
    for (const e of sent) {
      const text = JSON.stringify(e);
      expect(text, e.event).not.toMatch(SECRETS);
      expect(Object.keys(e.properties).filter((k) => /gclid|gad_source|fbclid|utm_content/.test(k)), e.event).toEqual([]);
      expect(e.properties.$current_url).toBe("https://azmfit.co/en/");
      expect(e.properties.$session_entry_url).toBe("https://azmfit.co/en/");
    }
  });

  it("is anonymous and cookieless: no person properties, nothing stored in the browser", () => {
    for (const e of sent) {
      expect(e.$set, e.event).toBeUndefined();
      expect(e.$set_once, e.event).toBeUndefined();
      expect(e.properties.$process_person_profile, e.event).toBe(false);
    }
    expect(document.cookie).toBe("");
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
  });

  it("the coach-app link carries the campaign of this visit; nothing else from the URL", () => {
    const href = new URL((document.getElementById("start") as HTMLAnchorElement).href);
    expect(Object.fromEntries(href.searchParams)).toEqual({
      utm_source: "newsletter",
      utm_medium: "site",
      utm_campaign: "hero_start",
      landing_cta: "hero_start",
    });
  });

  it("the guard reported nothing to Sentry for this ordinary visit", () => {
    expect(sentryCapture).not.toHaveBeenCalled();
  });
});
