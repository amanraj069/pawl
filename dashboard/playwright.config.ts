import { defineConfig, devices } from "@playwright/test";

const PORT = 4321;

export default defineConfig({
  testDir: "tests",
  fullyParallel: false,
  reporter: "list",
  use: { baseURL: `http://127.0.0.1:${String(PORT)}`, ...devices["Desktop Chrome"], viewport: { width: 1280, height: 900 } },
  webServer: { command: "node scripts/serve.mjs", url: `http://127.0.0.1:${String(PORT)}/`, reuseExistingServer: false, env: { PORT: String(PORT) } },
});
