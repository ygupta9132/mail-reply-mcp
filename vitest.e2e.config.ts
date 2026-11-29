import { defineConfig } from "vitest/config";

// End-to-end tests against a throwaway GreenMail server in Docker (see
// test/e2e/greenmail.ts for the docker run command). Files run one at a time
// because they share the same test mailboxes.
export default defineConfig({
  test: {
    include: ["test/e2e/**/*.e2e.test.ts"],
    globalSetup: ["test/e2e/global-setup.ts"],
    fileParallelism: false,
    testTimeout: 30000,
    hookTimeout: 30000,
  },
});
