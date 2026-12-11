// The shipped material libraries, keyed the way recipes import them (`@<library>/<path>`):
// Standard includes the reusable MaterialSpec starter recipes.
// crates/catalog/build.rs indexes the same directories for native and Wasm builds.
import { libraryKey } from "./library-key.ts";
export { libraryKey };

const sources = import.meta.glob<string>(
  [
    "../../crates/engine/src/materialspec/assets/**/*.material.ts",
  ],
  { eager: true, query: "?raw", import: "default" },
);

const styleSources = import.meta.glob<unknown>(
  ["../../crates/engine/src/style/assets/**/*.style.json"],
  { eager: true, import: "default" },
);

/** Shipped material modules for source imports. */
export const materialModules: Record<string, string> = Object.fromEntries(
  Object.entries(sources).map(([path, source]) => [libraryKey(path), source]),
);

/** Every shipped style by its library key. */
export const shippedStyles: Record<string, unknown> = Object.fromEntries(
  Object.entries(styleSources).map(([path, style]) => [libraryKey(path).replace(/\.style\.json$/, ""), style]),
);
