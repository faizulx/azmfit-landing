// Browser entry for landing analytics (taxonomy E1 `$pageview`, E3 `cta_clicked`).
//
// Privacy-by-default posture (D-20261211-3, standards S9), all set HERE and
// nowhere else:
//   - cookieless: persistence 'memory' writes nothing to cookies/localStorage;
//   - no session replay, no autocapture, no heatmaps/dead clicks, no surveys;
//   - person profiles only after identify (landing never identifies);
//   - Do-Not-Track respected; no remote script loading;
//   - every outgoing event passes `sanitizeProperties` (allow-list).
// Analytics failures never reach the page: every public function swallows errors.

import posthog from "posthog-js";
import {
  POSTHOG_HOST,
  POSTHOG_PROJECT_KEY,
  COACH_APP_URL,
} from "./config";
import {
  CTA_DESTINATIONS,
  CTA_IDS,
  EVENTS,
  type CtaDestination,
  type CtaId,
  type EventProps,
  type LandingEvent,
  type StandardProps,
} from "./events";
import {
  coachAppHref,
  isProductionHost,
  langOf,
  readCampaign,
  referrerDomain,
  routeTemplate,
  sanitizeProperties,
} from "./sanitize";

declare const __APP_VERSION__: string;

function isCtaId(value: string | undefined): value is CtaId {
  return CTA_IDS.some((id) => id === value);
}

function isDestination(value: string | undefined): value is CtaDestination {
  return CTA_DESTINATIONS.some((d) => d === value);
}

function capture<E extends LandingEvent>(event: E, props: EventProps[E]): void {
  try {
    posthog.capture(event, props);
  } catch {
    // analytics must never break the page
  }
}

/** Standard super properties (taxonomy §1). */
export function standardProps(hostname: string, htmlLang: string): StandardProps {
  return {
    platform: "landing",
    app_version: __APP_VERSION__,
    is_internal: !isProductionHost(hostname),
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
  capture(EVENTS.pageview, {
    route: routeTemplate(win.location.pathname),
    lang: langOf(win.document.documentElement.lang),
    referrer_domain: referrerDomain(win.document.referrer, win.location.hostname),
    ...readCampaign(win.location.search),
  });
}

/** Starts analytics. Returns a disposer that removes the click listener (used by tests). */
export function initLandingAnalytics(win: Window = window): () => void {
  const listeners = new AbortController();
  try {
    posthog.init(POSTHOG_PROJECT_KEY, {
      api_host: POSTHOG_HOST,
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
        return { ...cr, properties: sanitizeProperties(cr.properties ?? {}) };
      },
    });
    posthog.register({
      ...standardProps(win.location.hostname, win.document.documentElement.lang),
    });
    decorateCoachAppLinks(win.document, win.location.search);
    win.document.addEventListener("click", (e) => onCtaClick(e, win), {
      signal: listeners.signal,
    });
    capturePageview(win);
  } catch (error) {
    // Analytics must never break the page; leave a console trace for debugging.
    console.warn("[analytics] init failed", error);
  }
  return () => listeners.abort();
}
