// The SDK configuration of the landing site (ADR-0001 D3; contract block
// `sdk_properties.sdk_config`).
//
// posthog-js can call twelve network endpoints. The taxonomy uses one: event
// capture. Every other endpoint is switched off HERE, explicitly, so that no
// switch is left to an SDK default that an upgrade could flip. Two endpoints
// (early access features, the remote config payload) have no switch: they are
// reached only through SDK methods, and the seam calls only the methods listed
// below (`architecture.test.ts`).
//
// Deliberately absent from this file: an option that names a second host or
// another capture path, and a preloaded SDK config. The capture endpoint is
// `<api_host>/e/`, and the all-request test asserts it.

/** Every off switch, at the value that keeps the feature and its endpoint off. */
export const SDK_OFF_SWITCHES = {
  /** No `/flags/` request and no remote config fetch. */
  advanced_disable_flags: true,
  /** The SDK loads no script from the asset host. */
  disable_external_dependency_loading: true,
  disable_session_recording: true,
  disable_surveys: true,
  disable_product_tours: true,
  disable_conversations: true,
  capture_performance: false,
  capture_heatmaps: false,
  capture_dead_clicks: false,
  rageclick: false,
  autocapture: false,
  disable_web_experiments: true,
  opt_in_site_apps: false,
} as const;

/** The options of this surface besides the off switches. */
export const SDK_LANDING_OPTIONS = {
  /** E1 is captured by the seam, once per page load, with the catalogue's properties. */
  capture_pageview: false,
  capture_pageleave: false,
  capture_exceptions: false,
  /** The landing site never identifies anyone, so no person profile is created. */
  person_profiles: "identified_only",
  /** SDK state lives in memory for one page load: no cookie, no browser storage. */
  persistence: "memory",
  respect_dnt: true,
} as const;

/** The SDK methods the seam (./client) may call. */
export const SDK_METHODS_CALLED_BY_THE_SEAM = ["init", "capture"] as const;
/** SDK members the seam reads without sending or storing anything: none. */
export const SDK_READ_ONLY_METHODS_CALLED_BY_THE_SEAM = [] as const;
