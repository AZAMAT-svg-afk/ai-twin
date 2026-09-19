import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "./tests",
  timeout: 60000,
  expect: { timeout: 12000 },
  fullyParallel: false,
  use: {
    baseURL: "http://localhost:8081",
    viewport: { width: 1440, height: 1050 },
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  webServer: [
    {
      command: "npm run api",
      url: "http://127.0.0.1:4318/api/health",
      reuseExistingServer: true,
      timeout: 30000,
    },
    {
      command: "npm run web",
      url: "http://localhost:8081",
      reuseExistingServer: true,
      timeout: 90000,
    },
  ],
});
