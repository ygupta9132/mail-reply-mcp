import { defineConfig } from "vitest/config";

// Unit tests only. The end-to-end tests need the local GreenMail server and run
// with `npm run test:e2e` (vitest.e2e.config.ts).
export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    exclude: ["test/e2e/**", "node_modules/**"],
  },
});
