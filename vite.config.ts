import { svelte } from "@sveltejs/vite-plugin-svelte";
import { defineConfig } from "vitest/config";

export default defineConfig({
  // Relative base so the build works at https://<user>.github.io/<repo>/
  base: "./",
  plugins: [svelte()],
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
  },
});
