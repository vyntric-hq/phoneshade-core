import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // The files that use Postgres share one test database and rebuild it for each test,
    // so they take turns.
    fileParallelism: false,
  },
});
