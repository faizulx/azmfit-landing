import { describe, expect, it } from "vitest";
import {
  coachAppHref,
  isProductionHost,
  langOf,
  readCampaign,
  referrerDomain,
  routeTemplate,
  sanitizeProperties,
  stripQuery,
  validSlug,
} from "./sanitize";
import { ALLOWED_PROPERTY_KEYS } from "./events";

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
  it("only azmfit.co and www.azmfit.co are production", () => {
    expect(isProductionHost("azmfit.co")).toBe(true);
    expect(isProductionHost("WWW.AZMFIT.CO")).toBe(true);
    for (const h of ["localhost", "127.0.0.1", "azmfit.github.io", "evil-azmfit.co", "azmfit.co.evil.com"]) {
      expect(isProductionHost(h)).toBe(false);
    }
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

describe("sanitizeProperties (before_send gate)", () => {
  it("keeps allow-listed keys and drops every other non-$ key", () => {
    const out = sanitizeProperties({
      platform: "landing",
      route: "/en/",
      utm_source: "x",
      gclid: "ABC",
      fbclid: "Z",
      utm_content: "secret",
      email: "a@b.co",
      free_text: "hello",
    });
    expect(Object.keys(out).sort()).toEqual(["platform", "route", "utm_source"]);
  });

  it("keeps the transport keys posthog needs (token, distinct_id) and nothing else unknown", () => {
    const out = sanitizeProperties({ token: "t", distinct_id: "d", other: "x" });
    expect(out).toEqual({ token: "t", distinct_id: "d" });
  });

  it("removes person-property blobs and the raw user agent", () => {
    const out = sanitizeProperties({ $set: { email: "a@b.co" }, $set_once: { $initial_referrer: "x" }, $raw_user_agent: "Mozilla/5.0", route: "/" });
    expect(out).toEqual({ route: "/" });
  });

  it("strips query and hash from $-URLs and reduces $referrer to an origin", () => {
    const out = sanitizeProperties({
      $current_url: "https://azmfit.co/en/?utm_source=a&email=a%40b.co#top",
      $initial_current_url: "https://azmfit.co/en/?gclid=1",
      $referrer: "https://www.google.com/search?q=my+private+query",
      $host: "azmfit.co",
      $screen_width: 1280,
    });
    expect(out.$current_url).toBe("https://azmfit.co/en/");
    expect(out.$initial_current_url).toBe("https://azmfit.co/en/");
    expect(out.$referrer).toBe("https://www.google.com");
    expect(out.$host).toBe("azmfit.co");
    expect(out.$screen_width).toBe(1280);
    expect(JSON.stringify(out)).not.toMatch(/gclid|private|email|utm_/);
  });

  it("stripQuery leaves non-URLs alone", () => {
    expect(stripQuery("azmfit.co")).toBe("azmfit.co");
  });

  it("the allow-list contains nothing that could carry personal data", () => {
    const banned = /name|email|phone|message|body|text|note|weight|food|exercise|user_id|client_id|coach_id|ip|url|query|search/i;
    const violations = ALLOWED_PROPERTY_KEYS.filter((k) => banned.test(k));
    expect(violations).toEqual([]);
  });
});
