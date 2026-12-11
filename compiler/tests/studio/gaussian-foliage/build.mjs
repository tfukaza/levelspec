import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { libraryPath } from "../../../tools/libraries.mjs";
import { ground } from "./site.mjs";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const out = resolve(root, "generated/treespec-gaussian-foliage");
const studio = process.env.STUDIO_CLI ?? "superspec-studio";

mkdirSync(out, { recursive: true });
const sitePath = resolve(out, "site.json");
writeFileSync(sitePath, JSON.stringify({ ground }));
const fixtures = resolve(root, "crates/engine/src/treespec/fixtures");
for (const [packet, source, args] of [
  ["brush.tree.lsp1", resolve(fixtures, "shrubs/brush.tree.json"), []],
  ["brush.grass.lsp1", resolve(fixtures, "grass/brush.grass.json"), ["--site", sitePath]],
  ["birch.tree.lsp1", libraryPath("@standard/trees/birch-twigged.tree.json"), []],
  ["poplar.tree.lsp1", resolve(fixtures, "trees/poplar-twigged.tree.json"), []],
]) {
  const marks = resolve(out, packet.replace(/\.lsp1$/, ".gaussian.bin"));
  const bytes = execFileSync(studio, ["scene", source, ...args, "--gaussian", marks], { maxBuffer: 32 * 1024 * 1024 });
  writeFileSync(resolve(out, packet), bytes);
}
console.log("Built TreeSpec scene and Gaussian draw data for the shrub, grass, birch and poplar in " + out);
