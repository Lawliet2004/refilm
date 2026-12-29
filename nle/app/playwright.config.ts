import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "./tests/e2e",
  timeout: 45_000,
  expect: { timeout: 7000 },
  workers: 2,
  fullyParallel: false,
  reporter: "list",
  outputDir: "../../.artifacts/refilm-test",
  use: {
    baseURL: "http://127.0.0.1:1486",
    viewport: { width: 1440, height: 900 },
    // A missing control should fail quickly, not use up the whole test.
    actionTimeout: 10_000,
    browserName: "chromium",
    channel: process.env.REFILM_CHROME || undefined,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  webServer: {
    command: "npm run dev -- --host 127.0.0.1 --port 1486",
    url: "http://127.0.0.1:1486",
    reuseExistingServer: !process.env.CI,
  },
});
