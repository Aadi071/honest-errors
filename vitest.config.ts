import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    testTimeout: 120_000,
    sequence: { concurrent: true },
    // Every test starts an app many times. More at once makes slow starts look stuck.
    maxConcurrency: 2,
    maxWorkers: 4,
  },
});
