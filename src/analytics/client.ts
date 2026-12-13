// The capture seam: the ONLY file of the landing site that talks to the PostHog
// SDK (ADR-0001 D1, D3, D5, D6). Taxonomy E1 `$pageview`, E3 `cta_clicked`.
//
// - No-op without configuration (./config): without a key and a host analytics
//   does not start at all.
// - One endpoint: every SDK feature the taxonomy does not use is switched off by
//   ./sdkConfig, and this file calls only the SDK methods listed there.
// - Every event the SDK is about to send goes through the event guard
//   (./sanitize), which builds the outgoing event from the catalogue's allow-list.
// - Nothing is registered with the SDK. The four standard properties are held in
//   memory for the page load and written on each event by the guard, so no event
//   inherits one from anywhere else.
// - A capture function returns what the SDK returned: `accepted` means accepted
//   by the SDK for dispatch. It does not mean queued, sent or acknowledged.
// - Failure isolation (standards S6): every SDK call runs through `callSdk`, so
//   an analytics error never reaches the page and is reported with a code.

import posthog from "posthog-js";
import { readAnalyticsConfig, type AnalyticsConfig } from "./config";
import { COACH_APP_URL } from "../config/site";
import {
  CTA_DESTINATIONS,
  CTA_IDS,
  EVENTS,
  PLATFORM,
  type CaptureOutcome,
  type CtaDestination,
  type CtaId,
  type EventProps,
  type LandingEvent,
  type StandardProps,
} from "./catalogue";
import { callSdk, eventDetail, reportAnalyticsError, runSafely } from "./report";
import { routeOf } from "./routes";
import {
  appVersion,
  buildOutgoingEvent,
  coachAppHref,
  isProductionHost,
  langOf,
  readCampaign,
  referrerDomain,
  undeclaredProps,
  type GuardContext,
  type OutgoingEvent,
} from "./sanitize";
import { SDK_LANDING_OPTIONS, SDK_OFF_SWITCHES } from "./sdkConfig";

declare const __APP_VERSION__: string | undefined;

/** True once PostHog is initialised. Until then every capture is a no-op. */
let started = false;

function isCtaId(value: string | undefined): value is CtaId {
  return CTA_IDS.some((id) => id === value);
}

function isDestination(value: string | undefined): value is CtaDestination {
  return CTA_DESTINATIONS.some((d) => d === value);
}

/**
 * The four standard properties (taxonomy §1), derived once per page load.
 * `astro build` replaces `__APP_VERSION__` with the short commit SHA of the
 * build (astro.config.mjs). Where nothing replaced it, there is no stamp and
 * `app_version` is `dev`.
 */
export function standardProps(
  hostname: string,
  htmlLang: string,
  config: AnalyticsConfig = readAnalyticsConfig(),
): StandardProps {
  return {
    platform: PLATFORM,
    app_version: appVersion(typeof __APP_VERSION__ === "undefined" ? undefined : __APP_VERSION__),
    is_internal: !isProductionHost(hostname, config.productionHost),
    app_language: langOf(htmlLang),
  };
}

/**
 * What the event guard needs from this page load. The four standard properties
 * and the campaign tags are derived once, here, and held in memory: they are
 * never registered with the SDK and never stored.
 */
function guardContextOf(win: Window, projectKey: string, config: AnalyticsConfig): GuardContext {
  const standard = standardProps(win.location.hostname, win.document.documentElement.lang, config);
  const campaign = readCampaign(win.location.search);
  return {
    projectKey,
    standard: () => standard,
    location: () => ({ origin: win.location.origin, pathname: win.location.pathname }),
    campaign: () => campaign,
    report: (code, detail) => reportAnalyticsError("before_send", code, detail),
  };
}

/** The properties our code may pass for `event`: undeclared keys are left out and reported. */
function declaredProps(event: string, props: object): Record<string, unknown> {
  const out: Record<string, unknown> = { ...props };
  for (const key of undeclaredProps(event, out)) {
    delete out[key];
    reportAnalyticsError("schema_violation", "unknown_property", eventDetail(event));
  }
  return out;
}

/**
 * Capture a catalogued event. The outcome is decided from the SDK's return
 * value alone (ADR D5). Never throws. A property the catalogue does not declare
 * for the event is left out before the SDK is called, and that is reported: the
 * types forbid it at a call site, and the guard would drop it anyway, but a
 * mistake of our own code must not be dropped silently.
 */
export function captureEvent<E extends LandingEvent>(event: E, props: EventProps[E]): CaptureOutcome {
  if (!started) return "disabled";
  const payload = declaredProps(event, props);
  const result = callSdk("capture", () => posthog.capture(event, payload));
  if (!result.ok) return "failed";
  if (result.value) return "accepted";
  // The SDK returned nothing. The seam does not decide why: the guard reports
  // its own drops, and `sdk_rate_limited` when it sees the SDK's warning event.
  reportAnalyticsError("capture", "capture_not_accepted");
  return "not_accepted";
}

/** Add campaign tags to every link into the coach app, so middle-click works too. */
export function decorateCoachAppLinks(doc: Document, search: string): void {
  doc
    .querySelectorAll<HTMLAnchorElement>('a[data-cta][data-cta-destination="coach_app"]')
    .forEach((a) => {
      const id = a.dataset.cta;
      if (!isCtaId(id)) return;
      a.href = coachAppHref(COACH_APP_URL, id, search);
    });
}

/** One delegated listener for every `data-cta` element (E3). Returns the capture outcome, or null when the click is not a CTA. */
export function onCtaClick(event: MouseEvent, win: Window): CaptureOutcome | null {
  const target = event.target;
  if (!(target instanceof Element)) return null;
  const el = target.closest<HTMLElement>("[data-cta]");
  if (!el) return null;
  const cta_id = el.dataset.cta;
  const destination = el.dataset.ctaDestination;
  if (!isCtaId(cta_id) || !isDestination(destination)) return null;
  return captureEvent(EVENTS.cta_clicked, {
    cta_id,
    destination,
    lang: langOf(win.document.documentElement.lang),
  });
}

/** E1: once per page load. The guard adds the campaign tags of the page. Returns the capture outcome. */
export function capturePageview(win: Window): CaptureOutcome {
  return captureEvent(EVENTS.$pageview, {
    route: routeOf(win.location.pathname),
    lang: langOf(win.document.documentElement.lang),
    referrer_domain: referrerDomain(win.document.referrer, win.location.hostname),
  });
}

/**
 * Starts analytics. Returns a disposer that removes the click listener (used by
 * tests). The campaign tags on coach-app links do not depend on analytics, so
 * they are added even when analytics is not configured.
 */
export function initLandingAnalytics(win: Window = window): () => void {
  const listeners = new AbortController();
  runSafely("init", () => decorateCoachAppLinks(win.document, win.location.search));

  const config = readAnalyticsConfig();
  const key = config.posthogKey;
  const host = config.posthogHost;
  if (!key) return () => listeners.abort();
  if (!host) {
    // A key without a host is a build mistake: say so instead of guessing a host.
    reportAnalyticsError("config", "config_host_missing");
    return () => listeners.abort();
  }

  const context = runSafely("standard_props", () => guardContextOf(win, key, config));
  if (!context.ok) return () => listeners.abort();
  const guard = context.value;
  // before_send: the event guard (./sanitize). It builds a new event or returns null; it never throws.
  const beforeSend = (event: unknown): OutgoingEvent | null => buildOutgoingEvent(event, guard);
  const result = callSdk("init", () => {
    posthog.init(key, { api_host: host, ...SDK_OFF_SWITCHES, ...SDK_LANDING_OPTIONS, before_send: beforeSend });
  });
  if (result.ok) {
    started = true;
    win.document.addEventListener("click", (e) => onCtaClick(e, win), {
      signal: listeners.signal,
    });
    capturePageview(win);
  }
  return () => {
    listeners.abort();
    started = false;
  };
}
