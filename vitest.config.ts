import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "jsdom",
    // jsdom serves the page from the production origin, so `is_internal`
    // logic is exercised with the real hostname rule.
    environmentOptions: { jsdom: { url: "https://azmfit.co/en/" } },
    // What `astro build` provides at build time: Astro's `site` and the two
    // analytics variables (placeholders: the tests never reach the network).
    env: {
      SITE: "https://azmfit.co",
      PUBLIC_POSTHOG_KEY: "phc_test_key",
      PUBLIC_POSTHOG_HOST: "https://ph.example",
    },
    // The build stamp (`__APP_VERSION__`, astro.config.mjs) is set per test run
    // by the setup file, not by `define`, so a test can also run without one.
    setupFiles: ["src/analytics/testing/setup.ts"],
    include: ["src/**/*.test.ts"],
    // posthog-js is a singleton. The tests that run the real SDK model a page
    // load as a fresh module graph (vi.resetModules), and that only re-evaluates
    // modules vitest itself loads. A package from node_modules is loaded by Node
    // and stays cached, so every "page load" after the first in a file would
    // reuse the first SDK instance, with the first page's guard and transport.
    // Inlining puts the package in the registry that is reset.
    // src/analytics/testing/sdkHarness.ts fails loudly if this is removed.
    server: { deps: { inline: ["posthog-js"] } },
  },
});
