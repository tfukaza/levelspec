import { execFile } from "node:child_process";
import { copyFile, mkdir, mkdtemp, open, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { parseArgs, promisify } from "node:util";
import { writeVariants } from "./variant.mjs";

const { values } = parseArgs({ options: {
  out: { type: "string" },
  engine: { type: "string" },
  superspec: { type: "string" },
  variant: { type: "string", multiple: true },
  resolution: { type: "string" },
  "mobile-resolution": { type: "string" },
  probes: { type: "string" },
  reflections: { type: "string" },
  preview: { type: "boolean" },
} });
const variants = ["photographic-day", "photographic-night", "painterly-day", "painterly-night"];
const selected = [...new Set(values.variant ?? variants)];
if (selected.some(name => !variants.includes(name))) throw Error("Unknown Industrial Courtyard variant.");
const root = fileURLToPath(new URL(".", import.meta.url));
const output = resolve(values.out ?? join(root, "../../generated/industrial-courtyard"));
const engine = resolve(values.engine ?? join(root, "../../../superspec"));
const executable = values.superspec ?? process.env.RUST_CLI ?? "superspec";
const { stageMobileCity } = await import(pathToFileURL(join(engine, "tools/kowloon-export/city-mobile-delivery.mjs")).href);
const invoke = promisify(execFile);
const cache = join(output, "lighting-cache");
const source = join(output, "source");
const delivery = join(output, values.preview ? "preview" : "delivery");
const resolution = values.resolution ?? (values.preview ? "1024" : "2048");
const mobileResolution = values["mobile-resolution"] ?? String(Math.min(Number(resolution), 1024));
const mobileBudget = { resolution: mobileResolution, probes: values.probes ?? "1.5", reflections: values.reflections ?? "128" };
const standardBudget = values.preview ? { ...mobileBudget, resolution } : {
  resolution, probes: values.probes ?? "0.35", reflections: values.reflections ?? "256",
};

async function bake(aml, destination, budget) {
  const parameters = [aml, "--out", destination, "--game", "--cache", cache, "--baked-resources", "scene",
    "--resolution", budget.resolution, "--probes", budget.probes, "--reflections", budget.reflections, "--json"];
  const baking = invoke(executable, ["bake", ...parameters], { windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
  baking.child.stderr.pipe(process.stderr);
  const { stdout } = await baking.catch(error => {
    throw new Error(error.stdout?.trim() || error.message, { cause: error });
  });
  return JSON.parse(stdout).report;
}

await mkdir(delivery, { recursive: true });
const lock = join(output, ".publish.lock");
const lease = await open(lock, "wx");
try {
  await lease.writeFile(String(process.pid));
  await writeVariants(source);
  for (const variant of selected) {
    const prepared = await mkdtemp(join(output, ".bake-"));
    const stage = await mkdtemp(join(delivery, ".stage-"));
    let keepPrevious = false;
    try {
      const directory = join(delivery, variant);
      const aml = join(source, variant + ".aml");
      const separateMobileBake = !values.preview && Object.keys(mobileBudget).some(key => mobileBudget[key] !== standardBudget[key]);
      const baked = await bake(aml, prepared, standardBudget);
      const mobileSource = separateMobileBake ? join(prepared, "mobile") : prepared;
      const mobileBake = separateMobileBake ? await bake(aml, mobileSource, mobileBudget) : baked;
      if (separateMobileBake) {
        const [standardCollision, mobileCollision] = await Promise.all([prepared, mobileSource]
          .map(directory => readFile(join(directory, "collision.glb"))));
        if (!standardCollision.equals(mobileCollision)) throw Error(`${variant} and its mobile bake disagree on collision.`);
      }
      const reports = {};
      for (const preset of values.preview ? [] : ["low", "very-low"]) {
        const file = `scene.${preset}.glb`;
        const report = await stageMobileCity(join(mobileSource, "scene.glb"), join(stage, file), preset, { prepareClusters: false });
        reports[preset] = { ...report, destination: join(directory, file) };
      }
      for (const name of ["scene.glb", "collision.glb", "game.json", "manifest.json"]) {
        await copyFile(join(prepared, name), join(stage, name));
      }
      await writeFile(join(stage, "delivery.json"), JSON.stringify({
        variant, standard: join(directory, "scene.glb"), bake: baked, mobileBake: values.preview ? undefined : mobileBake, mobile: reports,
      }, null, 2) + "\n");
      const backup = join(prepared, "previous");
      let hadPrevious = false;
      try {
        await rename(directory, backup);
        hadPrevious = true;
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
      try { await rename(stage, directory); }
      catch (error) {
        if (hadPrevious) {
          try { await rename(backup, directory); }
          catch (rollback) {
            keepPrevious = true;
            throw new AggregateError([error, rollback], `Preserved the previous delivery at ${backup}.`);
          }
        }
        throw error;
      }
      console.log(`Published ${variant} in ${dirname(join(directory, "scene.glb"))}`);
    } finally {
      await rm(stage, { force: true, recursive: true });
      if (!keepPrevious) await rm(prepared, { force: true, recursive: true });
    }
  }
} finally {
  await lease.close();
  await rm(lock, { force: true });
}
