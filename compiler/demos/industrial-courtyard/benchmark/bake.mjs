import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { publishLighting } from "../../../tools/lighting/publish.mjs";
import { projectInputs } from "../../../tools/lighting/project.mjs";
import { root, selectProjects } from "../projects.mjs";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    before: { type: "string" }, after: { type: "string" },
    out: { type: "string" }, repeats: { type: "string", default: "3" },
  },
});
const repeats = Number(values.repeats);
if (!values.before || !values.after || !Number.isSafeInteger(repeats) || repeats < 1)
  throw Error("Pass --before and --after with release superspec binaries, and optionally --repeats with a positive count.");
const output = resolve(values.out ?? "generated/verification/studio-bake-performance");
await mkdir(output, { recursive: true });
const trial = await mkdtemp(join(output, "run-"));
const binaries = { before: resolve(values.before), after: resolve(values.after) };
const cases = ["coldDay", "firstNight", "returnToDay"];
const median = numbers => {
  const sorted = [...numbers].sort((a, b) => a - b);
  return (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2;
};

async function hashes(directory) {
  const files = (await readdir(directory, { recursive: true, withFileTypes: true }))
    .filter(file => file.isFile() && file.name !== "delivery.json" && file.name !== "lighting.json");
  const payload = {};
  for (const file of files) {
    const source = join(file.parentPath, file.name);
    const name = source.slice(directory.length + 1).replaceAll("\\", "/");
    payload[name] = createHash("sha256").update(await readFile(source)).digest("hex");
  }
  return payload;
}

async function run(variant, side, repeat) {
  const folder = join(trial, variant, String(repeat), side);
  const seed = join(folder, "seed");
  await cp(join(root, "projects", variant), seed, { recursive: true });
  const input = join(seed, "project.studio.json");
  const { source } = await projectInputs(input);
  const day = await readFile(source, "utf8");
  const night = day.replace(`@standard/${variant}-day.lighting.ts`, `@standard/${variant}-night.lighting.ts`);
  if (day === night) throw Error(`${variant} no longer uses the expected Day profile.`);
  const project = join(folder, "project");
  const results = {};
  for (const [i, name] of cases.entries()) {
    await writeFile(source, i === 1 ? night : day);
    console.log(`${variant} ${repeat} ${side} ${name}`);
    const started = performance.now();
    const build = await publishLighting(input, project, { superspec: binaries[side] });
    const wallSeconds = (performance.now() - started) / 1000;
    const generation = join(project, build.generation);
    const receipt = JSON.parse(await readFile(join(generation, "receipts/delivery.json"), "utf8"));
    results[name] = {
      wallSeconds, generation, materialBake: receipt.sharedBake?.materialBake ?? receipt.bakeByTier.high.materialBake,
      transport: Object.fromEntries(Object.entries(receipt.bakeByTier)
        .map(([tier, bake]) => [tier, bake.transportCache])),
      files: await hashes(generation),
    };
    await writeFile(join(folder, "results.json"), JSON.stringify(results, null, 2) + "\n");
  }
  return results;
}

const variants = {};
for (const { id } of selectProjects(positionals)) {
  const runs = [];
  for (let repeat = 1; repeat <= repeats; repeat++) {
    const result = {};
    for (const side of repeat % 2 === 1 ? ["before", "after"] : ["after", "before"])
      result[side] = await run(id, side, repeat);
    runs.push(result);
  }
  variants[id] = Object.fromEntries(cases.map(name => {
    const before = median(runs.map(run => run.before[name].wallSeconds));
    const after = median(runs.map(run => run.after[name].wallSeconds));
    const changed = new Set();
    for (const run of runs) {
      const a = run.before[name].files, b = run.after[name].files;
      for (const file of new Set([...Object.keys(a), ...Object.keys(b)]))
        if (a[file] !== b[file]) changed.add(file);
    }
    const improvement = 1 - after / before;
    const target = name === "firstNight" ? 0.2 : name === "returnToDay" ? 0.5 : undefined;
    return [name, { before, after, improvement, target,
      meetsTarget: target === undefined ? undefined : improvement >= target, changed: [...changed].sort() }];
  }));
}
const summary = { repeats, binaries, variants };
await writeFile(join(trial, "summary.json"), JSON.stringify(summary, null, 2) + "\n");
console.log(JSON.stringify({ trial, ...summary }, null, 2));
