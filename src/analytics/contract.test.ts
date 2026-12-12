// The catalogue of this repo equals the cross-repo analytics contract
// (ADR-0001, standards S3: "kept in sync by a test").
//
// `taxonomy.contract.json` is a byte-for-byte copy of the AzmFit workspace file
// docs/engineering/analytics/taxonomy.contract.json, the machine-readable twin of
// the Q1 event taxonomy. The coach studio and the mobile app carry the same file
// and the same test, so an event or property renamed on one side fails a test
// instead of silently splitting a funnel.
import { describe, expect, it } from "vitest";
import rawContract from "./taxonomy.contract.json";
import {
  CAMPAIGN_KEYS,
  CTA_DESTINATIONS,
  CTA_IDS,
  EVENTS,
  EVENT_SCHEMA,
  LANGS,
  PLATFORM,
  STANDARD_PROPERTY_KEYS,
  type CampaignProps,
  type EventDef,
  type EventProps,
  type LandingEvent,
} from "./catalogue";
import { standardProps } from "./client";

type Spec = string | string[];
interface SurfaceDef {
  required: Record<string, Spec>;
  optional: Record<string, Spec>;
}
interface Contract {
  standard_properties: Record<string, Spec>;
  person_properties: Record<string, { set: string[]; set_once: string[]; legacy_pii: string[] }>;
  events: Record<string, { id: string; web?: SurfaceDef; mobile?: SurfaceDef; landing?: SurfaceDef }>;
}
const contract: Contract = rawContract;

/** The surface of the contract this repo implements. */
const SURFACE = "landing";

/** The catalogue schema in the contract's JSON shape. */
function asContract(schema: Record<string, EventDef>): Record<string, SurfaceDef> {
  const out: Record<string, SurfaceDef> = {};
  for (const [name, def] of Object.entries(schema)) {
    out[name] = JSON.parse(JSON.stringify({ required: def.required, optional: def.optional ?? {} }));
  }
  return out;
}

describe("catalogue == taxonomy contract (landing surface)", () => {
  it("has exactly the contract's landing events, with the same properties, specs and enum values", () => {
    const expected: Record<string, SurfaceDef> = {};
    for (const [name, entry] of Object.entries(contract.events)) {
      const surface = entry[SURFACE];
      if (surface) expected[name] = surface;
    }
    const actual = asContract(EVENT_SCHEMA);
    expect(Object.keys(actual).sort()).toEqual(Object.keys(expected).sort());
    expect(actual).toEqual(expected);
  });

  it("derives the name constants and enums from the schema (a name is spelled once)", () => {
    expect(EVENTS).toEqual({ $pageview: "$pageview", cta_clicked: "cta_clicked" });
    expect(EVENT_SCHEMA.cta_clicked.required.cta_id).toBe(CTA_IDS);
    expect(EVENT_SCHEMA.cta_clicked.required.destination).toBe(CTA_DESTINATIONS);
    expect(EVENT_SCHEMA.$pageview.required.lang).toBe(LANGS);
    expect([...CAMPAIGN_KEYS].sort()).toEqual(Object.keys(EVENT_SCHEMA.$pageview.optional).sort());
  });

  it("standard properties: the same four keys, and this repo's platform is one the contract lists", () => {
    expect([...STANDARD_PROPERTY_KEYS].sort()).toEqual(Object.keys(contract.standard_properties).sort());
    expect(contract.standard_properties.platform).toContain(PLATFORM);
    expect(Object.keys(standardProps("azmfit.co", "en")).sort()).toEqual([...STANDARD_PROPERTY_KEYS].sort());
  });

  it("person properties: the landing site sets none (it never identifies a visitor)", () => {
    expect(contract.person_properties[SURFACE]).toEqual({ set: [], set_once: [], legacy_pii: [] });
  });
});

// ---- Type-level checks ---------------------------------------------------------
// The derived property types are part of the contract with call sites. Each line
// below fails `astro check` when the relation stops holding (the value `true` or
// `false` is no longer assignable), so no check has to be suppressed to test a rejection.
type Assignable<A, B> = [A] extends [B] ? true : false;
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;

const typeChecks = {
  allNames: true satisfies Same<LandingEvent, "$pageview" | "cta_clicked">,
  ctaKeysExact: true satisfies Same<keyof EventProps["cta_clicked"], "cta_id" | "destination" | "lang">,
  ctaIdIsEnum: false satisfies Assignable<{ cta_id: "made_up"; destination: "coach_app"; lang: "en" }, EventProps["cta_clicked"]>,
  langIsEnum: true satisfies Same<EventProps["cta_clicked"]["lang"], "en" | "ar">,
  missingRequiredRejected: false satisfies Assignable<{ route: string; lang: "en" }, EventProps["$pageview"]>,
  campaignIsOptional: true satisfies Assignable<{ route: string; lang: "en"; referrer_domain: string }, EventProps["$pageview"]>,
  campaignShape: true satisfies Same<CampaignProps, { utm_source?: string; utm_medium?: string; utm_campaign?: string }>,
  namesAreLiterals: true satisfies Same<(typeof EVENTS)["cta_clicked"], "cta_clicked">,
};

describe("derived property types", () => {
  it("compile-time relations hold (this test exists so the checks above are compiled and counted)", () => {
    expect(Object.keys(typeChecks)).toHaveLength(8);
  });
});
