import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// Pass the SuperSpec binary being reviewed, independently of the distribution pin.
const [cli] = process.argv.slice(2);
if (!cli) throw Error("Usage: node verify.mjs PATH_TO_SUPERSPEC");
const scene = fileURLToPath(new URL("street-to-lobby.aml", import.meta.url));
const output = mkdtempSync(join(tmpdir(), "street-to-lobby-"));
const run = (...args) => execFileSync(cli, args, { maxBuffer: 128 * 1024 * 1024 });

try {
  const source = readFileSync(scene, "utf8");
  const baseline = join(output, "canonical.aml");
  writeFileSync(baseline, source.replace(/\s*<assembly-lod\b[^]*?<\/assembly-lod>/, "")
    .replace(/\s*<visual-item id="far-[^"]+"[^>]*\/>/g, ""));
  const validate = path => JSON.parse(run("validate", path, "--json"));
  const before = validate(baseline);
  const after = validate(scene);
  assert.equal(before.success, true);
  assert.equal(after.success, true);
  assert.deepEqual(after.report.navigation, before.report.navigation);
  const glb = bytes => JSON.parse(bytes.subarray(20, 20 + bytes.readUInt32LE(12)).toString());
  const canonicalGeometry = path => {
    const bytes = run("glb", path, "--collision");
    const doc = glb(bytes);
    const binary = bytes.subarray(28 + bytes.readUInt32LE(12));
    return { meshes: doc.meshes, accessors: doc.accessors, views: doc.bufferViews, binary };
  };
  assert.deepEqual(canonicalGeometry(scene), canonicalGeometry(baseline));
  const visual = glb(run("glb", scene));
  const group = visual.extras.worldSpecAssemblyLods.groups.find(g => g.id === "entrance-frame");
  assert.ok(group, "Visual export must retain the entrance frame group");
  const reachable = new Set();
  const visit = id => {
    if (reachable.has(id)) return;
    reachable.add(id);
    for (const child of visual.nodes[id].children ?? []) visit(child);
  };
  for (const root of visual.scenes[visual.scene ?? 0].nodes) visit(root);
  assert.ok(group.coveredNodes.length >= 3);
  assert.ok(group.coveredNodes.every(id => reachable.has(id)));
  assert.ok(group.levels[0].nodes.length >= 3);
  assert.ok(group.levels[0].nodes.every(id => !reachable.has(id)));
  assert.equal(group.levels[0].distance, 12);
  assert.equal(group.levels[0].screenCoverage, 0.16);
  console.log("Entrance replacement is detached. Canonical collision geometry and sampled navigation match the independent entrance fittings.");
} finally {
  rmSync(output, { recursive: true, force: true });
}
