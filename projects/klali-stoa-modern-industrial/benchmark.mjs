import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const project = dirname(fileURLToPath(import.meta.url));
const engine = resolve(project, "../../../superspec");
const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { views: { type: "string" } },
});
const [directory, scenario, results] = positionals;
const scenarios = {
  "midrange-phone": ["very-low", "720x1280", 6],
  "high-end-phone": ["low", "900x1600", 4],
  "basic-laptop": ["low", "1920x1080", 4],
};
if (positionals.length !== 3 || !Object.hasOwn(scenarios, scenario))
  throw Error("Usage: benchmark.mjs TIERS_DIRECTORY midrange-phone|high-end-phone|basic-laptop RESULTS_DIRECTORY [--views FILE.json]");
const [tier, resolution, slowdown] = scenarios[scenario];
const entry = resolve(directory, tier, "scene.glb");
const route = values.views === undefined ? join(project, "views.json") : resolve(values.views);
const views = JSON.parse(await readFile(route, "utf8"));
if (!Array.isArray(views) || !views.length) throw Error("The camera file must contain at least one view.");
const poses = views.length;
for (const run of ["cold", "warm-1", "warm-2", "warm-3"]) {
  const out = resolve(results, scenario, run);
  const cli = [join(engine, "tests/published-city-bench.mjs"), entry, "--views", route, "--graphics", tier,
    "--cpu-throttle", String(slowdown), "--resolution", resolution, "--renderer", "webgl",
    "--frames", String(run === "cold" ? 120 : Math.ceil(7200 / poses)), "--out", out,
    run === "cold" ? "--first-traversal" : "--paced"];
  const child = spawnSync(process.execPath, cli, { cwd: engine, stdio: "inherit", windowsHide: true });
  if (child.error) throw child.error;
  if (child.status !== 0) throw Error(`Benchmark failed during ${scenario}/${run}.`);
  if (run === "cold") continue;
  const receipt = JSON.parse(await readFile(join(out, "results.json"), "utf8"));
  const measured = receipt.results;
  if (measured.length !== poses) throw Error("Missing traversal results.");
  for (const view of measured) {
    if (view.deliveredFps < 59 || view.frameMs.p95 > 18) {
      process.exitCode = 1;
      console.error(`${scenario}/${run}/${view.name} measured ${view.deliveredFps.toFixed(1)} FPS and ${view.frameMs.p95.toFixed(1)} ms p95.`);
    }
  }
}
