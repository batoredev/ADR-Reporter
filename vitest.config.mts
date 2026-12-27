import { fileURLToPath } from "node:url";
import { loadEnv } from "vite";
import { defineConfig } from "vitest/config";

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  return {
    resolve: {
      alias: {
        "@": fileURLToPath(new URL("./src", import.meta.url)),
        "server-only": fileURLToPath(new URL("./tests/stubs/server-only.ts", import.meta.url)),
      },
    },
    test: {
      include: ["tests/unit/**/*.test.ts", "tests/integration/**/*.test.ts"],
      environment: "node",
      // A test that runs out of time keeps working, and its faked readings then reach the test after it. The default of
      // 5 seconds is too close on a busy computer. Tests that measure time compare it themselves.
      testTimeout: 20_000,
      // The isolated test database is seeded with demo accounts. Background jobs recheck
      // whether those accounts are enabled, independently of the login endpoint.
      env: env.TEST_DATABASE_URL
        ? { DATABASE_URL: env.TEST_DATABASE_URL, TEST_DATABASE_URL: env.TEST_DATABASE_URL, DEMO_MODE: "true" }
        : {},
    },
  };
});
