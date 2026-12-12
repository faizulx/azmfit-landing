// Browser entry for landing analytics (taxonomy E1 `$pageview`, E3 `cta_clicked`).
// The ONLY file of the landing site that talks to the PostHog SDK (ADR-0001).
//
// Privacy-by-default posture (D-20261211-3, standards S9), all set HERE and
// nowhere else:
//   - cookieless: persistence 'memory' writes nothing to cookies/localStorage;
//   - no session replay, no autocapture, no heatmaps/dead clicks, no surveys;
//   - person profiles only after identify (landing never identifies);
//   - Do-Not-Track respected; no remote script loading;
//   - every outgoing event passes `sanitizeProperties` (the catalogue guard).
// Configuration comes from the environment (./config): without a key and a host
// analytics does not start at all. Failure isolation (standards S6): every SDK
// call runs inside `safely`, so an analytics error never reaches the page and is
// reported to Sentry (./report).

import posthog from "posthog-js";
import { readAnalyticsConfig, type AnalyticsConfig } from "./config";
import { COACH_APP_URL } from "../config/site";
import {
  CTA_DESTINATIONS,
  CTA_IDS,
  EVENTS,
  PLATFORM,
  type CtaDestination,
  type CtaId,
  type EventProps,
  type LandingEvent,
  type StandardProps,
} from "./catalogue";
import { reportAnalyticsError, safely } from "./report";
import {
  catalogueViolations,
  coachAppHref,
  isProductionHost,
  langOf,
  readCampaign,
  referrerDomain,
  routeTemplate,
  sanitizeProperties,
} from "./sanitize";

declare const __APP_VERSION__: string;

/** True once PostHog is initialised. Until then every capture is a no-op. */
let started = false;

function isCtaId(value: string | undefined): value is CtaId {
  return CTA_IDS.some((id) => id === value);
}

function isDestination(value: string | undefined): value is CtaDestination {
  return CTA_DESTINATIONS.some((d) => d === value);
}

/**
 * Capture a catalogued event. The types already restrict the payload; anything
 * the catalogue still does not allow at runtime is removed and reported by name.
 */
function capture<E extends LandingEvent>(event: E, props: EventProps[E]): void {
  if (!started) return;
  const payload: Record<string, unknown> = { ...props };
  for (const key of catalogueViolations(event, payload)) {
    delete payload[key];
    reportAnalyticsError(
      "schema_violation",
      new Error(`Analytics property removed: "${key}" is not allowed on "${event}"`),
      `${event}.${key}`,
    );
  }
  safely("capture", () => posthog.capture(event, payload), event);
}

/** Standard super properties (taxonomy §1), derived once per page load. */
export function standardProps(
  hostname: string,
  htmlLang: string,
  config: AnalyticsConfig = readAnalyticsConfig(),
): StandardProps {
  return {
    platform: PLATFORM,
    app_version: __APP_VERSION__,
    is_internal: !isProductionHost(hostname, config.productionHosts),
    app_language: langOf(htmlLang),
  };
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

/** One delegated listener for every `data-cta` element (E3). */
export function onCtaClick(event: MouseEvent, win: Window): void {
  const target = event.target;
  if (!(target instanceof Element)) return;
  const el = target.closest<HTMLElement>("[data-cta]");
  if (!el) return;
  const cta_id = el.dataset.cta;
  const destination = el.dataset.ctaDestination;
  if (!isCtaId(cta_id) || !isDestination(destination)) return;
  capture(EVENTS.cta_clicked, {
    cta_id,
    destination,
    lang: langOf(win.document.documentElement.lang),
  });
}

/** E1: once per page load. */
export function capturePageview(win: Window): void {
  capture(EVENTS.$pageview, {
    route: routeTemplate(win.location.pathname),
    lang: langOf(win.document.documentElement.lang),
    referrer_domain: referrerDomain(win.document.referrer, win.location.hostname),
    ...readCampaign(win.location.search),
  });
}

/**
 * Starts analytics. Returns a disposer that removes the click listener (used by
 * tests). The campaign tags on coach-app links do not depend on analytics, so
 * they are added even when analytics is not configured.
 */
export function initLandingAnalytics(win: Window = window): () => void {
  const listeners = new AbortController();
  safely("init", () => decorateCoachAppLinks(win.document, win.location.search), "links");

  const config = readAnalyticsConfig();
  const key = config.posthogKey;
  const host = config.posthogHost;
  if (!key) return () => listeners.abort();
  if (!host) {
    // A key without a host is a build mistake: say so instead of guessing a host.
    reportAnalyticsError("config", new Error("PUBLIC_POSTHOG_HOST is not set; analytics stays off"));
    return () => listeners.abort();
  }

  safely("init", () => {
    posthog.init(key, {
      api_host: host,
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
      before_send: (cr) => {
        if (!cr) return cr;
        try {
          return { ...cr, properties: sanitizeProperties(cr.event, cr.properties ?? {}) };
        } catch (error) {
          // Fail closed: an event that cannot be sanitised is not sent.
          reportAnalyticsError("before_send", error);
          return null;
        }
      },
    });
    posthog.register({
      ...standardProps(win.location.hostname, win.document.documentElement.lang, config),
    });
    started = true;
    win.document.addEventListener("click", (e) => onCtaClick(e, win), {
      signal: listeners.signal,
    });
    capturePageview(win);
  });
  return () => {
    listeners.abort();
    started = false;
  };
}
