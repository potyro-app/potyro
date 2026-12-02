import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    name: "app-wine-cellar",
    environment: "node",
    include: ["test/**/*.test.ts"],
  },
});
