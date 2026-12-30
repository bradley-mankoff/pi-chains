import cloudflare from "@cloudflare/oxlint-config";
import { defineConfig } from "oxlint";

export default defineConfig({
  extends: [cloudflare],
  env: { node: true, builtin: true, es2024: true },
  ignorePatterns: [...cloudflare.ignorePatterns, "tests/fixtures/**", "lint/anti-slop/**"],
  jsPlugins: [{ name: "anti-slop", specifier: "./lint/anti-slop/index.ts" }],
  rules: {
    "anti-slop/no-module-mocking": "error",
    "anti-slop/no-runtime-typeof": "off", // Boundary guards in extensions/chains.ts and lib/chain/*.ts validate unknown JSON by hand; a schema library adds a dependency for no behavioral gain.
    "anti-slop/no-shape-in-symbol-names": "error",
    "anti-slop/no-unknown-parameters": "off", // Same hand-rolled guards as above cover unknown params; a schema library adds a dependency for no behavioral gain.
    "anti-slop/require-readable-spacing": "error",
    "anti-slop/require-safety-comment-for-type-assertion": "error",
  },
  overrides: [
    {
      files: ["extensions/**", "lib/chain/**"],
      rules: {
        "eslint/no-console": "off", // The extension reports to stderr by design, staying silent only in TUI sessions where a mid-session write lands on the input box.
      },
    },
    {
      files: ["tests/**"],
      rules: {
        "typescript/no-floating-promises": "off", // node:test registers top-level test() calls without awaiting them.
      },
    },
  ],
});
