import { libraryKey } from "./library-key.ts";

const images = import.meta.glob<string>([
  "../../crates/engine/src/materialspec/assets/**/*.{png,jpg,jpeg}",
], { eager: true, query: "?url", import: "default" });

/** The catalog keys used by MaterialSpec sources and their compiled dependency records. */
export const materialImageUrls: Record<string, string> = Object.fromEntries(
  Object.entries(images).map(([path, url]) => [libraryKey(path), url]),
);
