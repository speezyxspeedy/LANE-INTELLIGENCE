import { defineConfig, devices } from '@playwright/test';
export default defineConfig({
  testDir: 'tests/e2e', fullyParallel: false, workers: 1, timeout: 45_000,
  use: { baseURL: 'http://localhost:4173', trace: 'retain-on-failure',
    launchOptions: { executablePath: process.env.LANE_CHROMIUM_PATH },
  },
  projects: [{ name: 'desktop', use: { ...devices['Desktop Chrome'] } }, { name: 'mobile', use: { ...devices['Pixel 7'] } }],
  webServer: {
    command: 'npm run dev -- --port 4173 --strictPort',
    url: 'http://localhost:4173/api/health',
    reuseExistingServer: false,
    timeout: 60_000,
    env: { LANE_ROUTES_SANDBOX_ONLY: '1' },
  },
});
