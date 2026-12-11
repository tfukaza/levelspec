// Runs `superspec bake --stage` for a scene a tool holds only as a GLB. The tool stages its
// geometry, diffuse albedo and emission (superspec_types::bake::Stage, world Z-up meters) and
// attaches what the Rust baker returns; no lighting is computed here.
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Matrix4, Quaternion, Vector3 } from "three";
import { nativeExecutable } from "../native-executable.mjs";

export const superspecCli = () => nativeExecutable("levelspec-compiler", process.env.RUST_CLI);

/** The viewer's Y-up frame to the domain's Z-up, as glTF's root turn undoes. */
export const zUp = ([x, y, z]) => [x, -z, y];

/** A glTF node's local transform from its translation, rotation and scale. */
export const transform = (t = [0, 0, 0], r = [0, 0, 0, 1], s = [1, 1, 1]) =>
  new Matrix4().compose(new Vector3(...t), new Quaternion(...r), new Vector3(...s));

/**
 * The document's physical lighting record shared by the baker and the viewer.
 */
export const lightingOf = json => json.extras?.superspec?.lighting;

/**
 * Bakes `stage`. Probe and reflection data can be returned directly. For lightmaps,
 * consume the page files while the temporary stage is open.
 */
export async function bakeStage(stage, { executable = superspecCli(), receivers = "hybrid" } = {}, consume) {
  if (stage.lightmap !== undefined && !consume) throw Error("A staged lightmap bake needs a page consumer.");
  const directory = await mkdtemp(join(tmpdir(), "superspec-bake-"));
  try {
    await writeFile(join(directory, "stage.json"), JSON.stringify(stage));
    await new Promise((done, fail) => {
      const options = stage.lightmap === undefined ? [] : ["--receivers", receivers];
      const child = spawn(executable, ["bake", "--stage", directory, ...options], {
        windowsHide: true, stdio: ["ignore", "ignore", "inherit"],
      });
      child.once("error", fail);
      child.once("close", (code, signal) => code === 0 ? done() : fail(Error(`superspec bake stopped (${signal ?? code})`)));
    });
    const read = name => readFile(join(directory, name));
    const json = async name => JSON.parse(await read(name));
    const optionalJson = async name => {
      try { return await json(name); }
      catch (error) { if (error.code !== "ENOENT") throw error; }
    };
    const pageBytes = name => {
      if (typeof name !== "string" || !/^[-\w]+\.bin$/.test(name)) throw Error("Invalid staged lightmap page resource.");
      return read(name);
    };
    const lightmap = stage.lightmap === undefined ? undefined : await json("lightmap.json");
    if (lightmap && lightmap.version !== 1) throw Error("The staged baker returned the wrong lightmap format.");
    const pages = lightmap?.pages.map(record => ({ record, async read() {
      const [transport, shadow] = await Promise.all([pageBytes(record.transportFile), pageBytes(record.shadowFile)]);
      return { record, transport, shadow };
    } }));
    const probes = stage.probes !== undefined || lightmap ? await optionalJson("probes.json") : undefined;
    const regions = stage.regionalProbes && lightmap ? await optionalJson("probeRegions.json") : undefined;
    if (stage.probes !== undefined && !probes) throw Error("Probe bake produced no record.");
    const result = {
      lightmap: lightmap ? { record: lightmap, pages } : undefined,
      probes: probes ? { record: probes, bytes: await read("probes.bin") } : undefined,
      probeRegions: regions && await Promise.all(regions.map(async ({ file, ...record }) =>
        ({ record, bytes: await pageBytes(file) }))),
      reflections: stage.reflections?.length ? await json("reflections.json") : undefined,
      report: await json("report.json"),
    };
    return consume ? await consume(result) : result;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
