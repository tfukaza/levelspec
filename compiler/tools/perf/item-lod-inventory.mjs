// Inspect each authored rendition at its actual parameter values using native Item Studio.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { libraryAssets } from "../libraries.mjs";
import { studioExecutable } from "../native-executable.mjs";

const [output = "generated/catalog-lod-review/items.json", ...keys] = process.argv.slice(2);
const folder = mkdtempSync(join(tmpdir(), "superspec-item-lods-"));
const controls = join(folder, "controls.json");
const cli = studioExecutable();
const results = [];
function review(item, result) {
  if (result.error) return "compile error";
  const [near] = result.levels;
  if (result.levels.length > 1) {
    const far = result.levels.at(-1);
    return (far.vertices < near.vertices || far.triangles < near.triangles || far.meshes < near.meshes || far.slots < near.slots)
      ? "measured reduction" : "declared alternative needs a non-default placement check";
  }
  const generators = item.parts.map(part => part.generator);
  if (generators.some(g => g.kind === "glb"))
    return near.triangles > 1000 ? "dense single-level import" : "single-level imported surface";
  if (generators.some(g => g.kind === "geometry")) return "single-level compound item";
  if (generators.some(g => g.openings?.length)) return "single-level opening or recess geometry";
  if (near.triangles <= 64) return "single-level low-poly geometry";
  return "single-level procedural geometry";
}
try {
  const items = libraryAssets().filter(asset => asset.key.endsWith(".geometry.json"))
    .sort((a, b) => a.key.localeCompare(b.key, "en"));
  for (const { key, path } of items) {
    if (keys.length && !keys.includes(key)) continue;
    const source = readFileSync(path);
    const item = JSON.parse(source.toString("utf8").replace(/^\uFEFF/, ""));
    const result = { key, sha256: createHash("sha256").update(source).digest("hex"), levels: [] };
    results.push(result);
    for (const [level, parameters] of [{}, ...(item.lods ?? []).map(lod => lod.parameters)].entries()) {
      writeFileSync(controls, JSON.stringify(parameters));
      try {
        const data = JSON.parse(execFileSync(cli, ["inspect", path, "--parameters", controls],
          { encoding: "utf8", maxBuffer: 128 * 1024 * 1024, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] }));
        const meshes = data.parts.flatMap(part => part.meshes);
        result.levels.push({ level, parameters, parts: data.parts.length, meshes: meshes.length,
          vertices: meshes.reduce((sum, mesh) => sum + mesh.vertices, 0),
          triangles: meshes.reduce((sum, mesh) => sum + mesh.triangles, 0),
          slots: new Set(meshes.map(mesh => mesh.slot)).size, bounds: data.bounds });
      } catch (error) {
        result.error = { level, diagnostic: String(error.stderr || error.message).slice(0, 1500) };
        break;
      }
    }
    result.review = review(item, result);
  }
} finally {
  rmSync(controls, { force: true });
  rmdirSync(folder);
}
mkdirSync(dirname(output), { recursive: true });
writeFileSync(output, JSON.stringify({ format: 1, source: "superspec-studio inspect", results }, null, 2) + "\n");
const errors = results.filter(item => item.error);
console.log(`${results.length} items, ${errors.length} errors; ${output}`);
const missing = keys.filter(key => !results.some(item => item.key === key));
if (missing.length) console.error("Unknown ItemSpec catalog keys:", missing);
if (errors.length || missing.length) process.exitCode = 1;
