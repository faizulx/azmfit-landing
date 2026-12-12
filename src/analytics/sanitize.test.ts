import { describe, expect, it } from "vitest";
import {
  catalogueViolations,
  coachAppHref,
  isProductionHost,
  langOf,
  matchesSpec,
  readCampaign,
  referrerDomain,
  routeTemplate,
  sanitizeProperties,
  stripQuery,
  validSlug,
} from "./sanitize";
import { EVENT_SCHEMA } from "./catalogue";

describe("validSlug / readCampaign", () => {
  it("accepts lowercase slugs up to 40 chars and rejects everything else", () => {
    expect(validSlug("hero_start")).toBe("hero_start");
    expect(validSlug("a".repeat(40))).toBe("a".repeat(40));
    expect(validSlug("a".repeat(41))).toBeUndefined();
    for (const bad of ["", "Has Space", "UPPER", "a@b.co", "x/y", "<script>", "ü"]) {
      expect(validSlug(bad)).toBeUndefined();
    }
    expect(validSlug(null)).toBeUndefined();
    expect(validSlug(undefined)).toBeUndefined();
  });

  it("reads only valid utm_source/medium/campaign and drops the rest", () => {
    const c = readCampaign(
      "?utm_source=newsletter&utm_medium=email&utm_campaign=Dec%20Promo&utm_content=x&utm_term=y&gclid=ABC&fbclid=Z&email=a%40b.co",
    );
    expect(c).toEqual({ utm_source: "newsletter", utm_medium: "email" });
    expect(readCampaign("")).toEqual({});
  });
});

describe("routeTemplate", () => {
  it("keeps plain paths and flattens anything odd", () => {
    expect(routeTemplate("/en/")).toBe("/en/");
    expect(routeTemplate("/ar/privacy/")).toBe("/ar/privacy/");
    expect(routeTemplate("/")).toBe("/");
    expect(routeTemplate("/en/<x>")).toBe("/other");
    expect(routeTemplate("/EN/")).toBe("/other");
  });
});

describe("referrerDomain", () => {
  it("returns the host only; empty, same-site and invalid are direct", () => {
    expect(referrerDomain("https://www.google.com/search?q=private+words", "azmfit.co")).toBe("www.google.com");
    expect(referrerDomain("https://t.co/abc#frag", "azmfit.co")).toBe("t.co");
    expect(referrerDomain("", "azmfit.co")).toBe("direct");
    expect(referrerDomain("https://azmfit.co/en/", "azmfit.co")).toBe("direct");
    expect(referrerDomain("not a url", "azmfit.co")).toBe("direct");
  });
});

describe("isProductionHost / langOf", () => {
  it("only the configured production hosts are production", () => {
    const hosts = ["azmfit.co", "www.azmfit.co"];
    expect(isProductionHost("azmfit.co", hosts)).toBe(true);
    expect(isProductionHost("WWW.AZMFIT.CO", hosts)).toBe(true);
    for (const h of ["localhost", "127.0.0.1", "azmfit.github.io", "evil-azmfit.co", "azmfit.co.evil.com"]) {
      expect(isProductionHost(h, hosts)).toBe(false);
    }
    expect(isProductionHost("azmfit.co", [])).toBe(false);
  });

  it("langOf defaults to en", () => {
    expect(langOf("ar")).toBe("ar");
    expect(langOf("en")).toBe("en");
    expect(langOf("fr")).toBe("en");
    expect(langOf("")).toBe("en");
    expect(langOf(null)).toBe("en");
  });
});

describe("coachAppHref (taxonomy §9.3)", () => {
  it("defaults to landing / site / <cta_id> and records landing_cta", () => {
    const u = new URL(coachAppHref("https://app.azmfit.co", "hero_start", ""));
    expect(u.origin).toBe("https://app.azmfit.co");
    expect(Object.fromEntries(u.searchParams)).toEqual({
      utm_source: "landing",
      utm_medium: "site",
      utm_campaign: "hero_start",
      landing_cta: "hero_start",
    });
  });

  it("keeps valid incoming utm_* and still records the button", () => {
    const u = new URL(
      coachAppHref("https://app.azmfit.co", "pricing_tier_2", "?utm_source=newsletter&utm_medium=email&utm_campaign=dec_launch"),
    );
    expect(Object.fromEntries(u.searchParams)).toEqual({
      utm_source: "newsletter",
      utm_medium: "email",
      utm_campaign: "dec_launch",
      landing_cta: "pricing_tier_2",
    });
  });

  it("never forwards invalid incoming values or non-campaign params", () => {
    const href = coachAppHref(
      "https://app.azmfit.co",
      "header_start",
      "?utm_source=<script>&gclid=ABC&email=a%40b.co",
    );
    expect(href).not.toContain("gclid");
    expect(href).not.toContain("email");
    expect(href).not.toContain("script");
    expect(new URL(href).searchParams.get("utm_source")).toBe("landing");
  });
});

describe("matchesSpec / catalogueViolations", () => {
  it("accepts only values of the declared shape", () => {
    expect(matchesSpec(["a", "b"], "a")).toBe(true);
    expect(matchesSpec(["a", "b"], "c")).toBe(false);
    expect(matchesSpec("campaign_tag", "hero_start")).toBe(true);
    expect(matchesSpec("campaign_tag", "Hero Start")).toBe(false);
    expect(matchesSpec("route", "/en/privacy/")).toBe(true);
    for (const bad of ["/en/?x=1", "/en/#top", "en"]) expect(matchesSpec("route", bad), bad).toBe(false);
    expect(matchesSpec("domain", "www.google.com")).toBe(true);
    expect(matchesSpec("domain", "direct")).toBe(true);
    expect(matchesSpec("domain", "https://www.google.com/x")).toBe(false);
    expect(matchesSpec("boolean", true)).toBe(true);
    expect(matchesSpec("integer", 1.5)).toBe(false);
  });

  it("names what the catalogue does not allow on an event; a valid payload has none", () => {
    expect(catalogueViolations("cta_clicked", { cta_id: "hero_start", destination: "coach_app", lang: "en" })).toEqual([]);
    expect(catalogueViolations("$pageview", { route: "/en/", lang: "ar", referrer_domain: "direct", utm_source: "x" })).toEqual([]);
    expect(catalogueViolations("cta_clicked", { cta_id: "made_up", destination: "coach_app", lang: "en", label: "Start free" })).toEqual(["cta_id", "label"]);
    expect(catalogueViolations("not_in_the_catalogue", { anything: 1 })).toEqual(["anything"]);
  });
});

describe("sanitizeProperties (before_send guard)", () => {
  it("keeps the event's declared properties and drops every other non-$ key", () => {
    const out = sanitizeProperties("$pageview", {
      platform: "landing",
      route: "/en/",
      utm_source: "x",
      gclid: "ABC",
      fbclid: "Z",
      utm_content: "secret",
      email: "a@b.co",
      free_text: "hello",
      title: "AzmFit - Coach Studio",
      cta_id: "hero_start",
    });
    expect(Object.keys(out).sort()).toEqual(["platform", "route", "utm_source"]);
  });

  it("is per event: a property of another event, or a value outside its spec, does not pass", () => {
    expect(sanitizeProperties("cta_clicked", { cta_id: "hero_start", destination: "coach_app", lang: "en", route: "/en/", utm_source: "x" })).toEqual({
      cta_id: "hero_start",
      destination: "coach_app",
      lang: "en",
    });
    expect(sanitizeProperties("cta_clicked", { cta_id: "Start free today!", destination: "coach_app", lang: "en" })).toEqual({
      destination: "coach_app",
      lang: "en",
    });
    expect(sanitizeProperties("$pageview", { route: "/en/?email=a%40b.co", lang: "en", referrer_domain: "direct" })).toEqual({
      lang: "en",
      referrer_domain: "direct",
    });
    expect(sanitizeProperties("some_sdk_event", { route: "/en/", platform: "landing", token: "t" })).toEqual({ platform: "landing", token: "t" });
  });

  it("keeps the transport keys posthog needs (token, distinct_id) and nothing else unknown", () => {
    const out = sanitizeProperties("$pageview", { token: "t", distinct_id: "d", other: "x" });
    expect(out).toEqual({ token: "t", distinct_id: "d" });
  });

  it("removes person-property blobs and the raw user agent", () => {
    const out = sanitizeProperties("$pageview", { $set: { email: "a@b.co" }, $set_once: { $initial_referrer: "x" }, $raw_user_agent: "Mozilla/5.0", route: "/" });
    expect(out).toEqual({ route: "/" });
  });

  it("removes the SDK's session-entry and initial copies of campaign and click-id parameters, whatever their name", () => {
    const out = sanitizeProperties("cta_clicked", {
      $session_entry_gclid: "SECRETCLICK",
      $session_entry_gad_source: "1",
      $session_entry_utm_source: "newsletter",
      $session_entry_some_future_click_id: "x",
      $initial_fbclid: "Z",
      $session_entry_url: "https://azmfit.co/en/?gclid=SECRETCLICK&email=a%40b.co",
      $session_entry_pathname: "/en/",
      $session_entry_referrer: "https://www.google.com/search?q=my+private+query",
      $session_entry_referring_domain: "www.google.com",
      $session_entry_host: "azmfit.co",
    });
    expect(out).toEqual({
      $session_entry_url: "https://azmfit.co/en/",
      $session_entry_pathname: "/en/",
      $session_entry_referrer: "https://www.google.com",
      $session_entry_referring_domain: "www.google.com",
      $session_entry_host: "azmfit.co",
    });
  });

  it("strips query and hash from URLs under any $ key, nested too, and reduces referrers to an origin", () => {
    const out = sanitizeProperties("$pageview", {
      $current_url: "https://azmfit.co/en/?utm_source=a&email=a%40b.co#top",
      $initial_current_url: "https://azmfit.co/en/?gclid=1",
      $referrer: "https://www.google.com/search?q=my+private+query",
      $pathname: "/en/?email=a%40b.co",
      $some_future_key: { nested: ["https://azmfit.co/ar/?gclid=2"] },
      $host: "azmfit.co",
      $screen_width: 1280,
    });
    expect(out.$current_url).toBe("https://azmfit.co/en/");
    expect(out.$initial_current_url).toBe("https://azmfit.co/en/");
    expect(out.$referrer).toBe("https://www.google.com");
    expect(out.$pathname).toBe("/en/");
    expect(out.$some_future_key).toEqual({ nested: ["https://azmfit.co/ar/"] });
    expect(out.$host).toBe("azmfit.co");
    expect(out.$screen_width).toBe(1280);
    expect(JSON.stringify(out)).not.toMatch(/gclid|private|email|utm_/);
  });

  it("stripQuery leaves non-URLs alone", () => {
    expect(stripQuery("azmfit.co")).toBe("azmfit.co");
  });

  it("no declared property name could carry personal data", () => {
    const banned = /name|email|phone|message|body|text|note|weight|food|exercise|user_id|client_id|coach_id|ip|url|query|search/i;
    const keys = Object.values(EVENT_SCHEMA).flatMap((def) => [...Object.keys(def.required), ...Object.keys("optional" in def ? def.optional : {})]);
    expect(keys.length).toBeGreaterThan(5);
    expect(keys.filter((k) => banned.test(k))).toEqual([]);
  });
});
