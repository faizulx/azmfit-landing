import { defineConfig } from "vitest/config";

export default defineConfig({
  define: { __APP_VERSION__: JSON.stringify("test") },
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
    include: ["src/**/*.test.ts"],
  },
});
