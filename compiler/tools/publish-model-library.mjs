/** Prebuild the reusable render.model templates of a StudioSpec prefab for an editable web game. */
import { createHash, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { pathToFileURL } from "node:url";
import {nativeExecutable} from "./native-executable.mjs";
import { libraryAssets } from "./libraries.mjs";
import { checkPrefab } from "../studiospec/src/prefab.ts";
import { modelSources } from "../studiospec/src/model.ts";

async function exportModel(cli, path, model, temporary) {
  const {parameters,guide}=model;
  const options = join(temporary, "parameters.json"), glb = join(temporary, "model.glb");
  // Send a raw import through the same Studio loader so relative images travel with its model.
  if (path.endsWith(".glb")) {
    if (Object.keys(parameters).length) throw Error(`Raw model ${path} does not declare parameters.`);
    const imported = await readFile(path);
    const definition = { format: "studiospec-geometry", version: 1, id: "model", collision: "none",
      parts: [{ id: "model", generator: { kind: "glb", asset: basename(path) } }] };
    const project = { schemaVersion: 1, kind: "geometry", entry: "model.geometry.json", modules: { "model.geometry.json": JSON.stringify(definition) },
      parameters: {}, seed: 0, resolution: 128, inspection: "final", mapping: "object", domain: [1, 1],
      base: {kind: "swatch"}, target: {scope: "mesh", enabled: false}, assets: { [basename(path)]: imported.toString("base64") } };
    path = join(temporary, "model.studio.json");
    await writeFile(path, JSON.stringify(project));
  }
  await writeFile(options, JSON.stringify(parameters));
  let args = ["glb", path, "--parameters", options, "--textures", "png"];
  if (guide) {
    const document = join(temporary, "model.aml");
    const prefab = {format:"studiospec-prefab",version:1,root:{id:"guided",components:[{id:"surface",type:"render.model",config:model}]}};
    await writeFile(join(temporary,"guided.prefab.json"),JSON.stringify(prefab));
    await writeFile(document,'<architecture version="1" id="model"><object id="guided" src="guided.prefab.json"/></architecture>');
    cli = nativeExecutable("levelspec-compiler",process.env.RUST_CLI ?? (isAbsolute(cli) ? join(dirname(cli),process.platform==="win32"?"levelspec-compiler.exe":"levelspec-compiler") : undefined));
    args = ["glb",document,"--no-uv","--textures","png"];
  }
  const child = spawn(cli, args, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  let log = "";
  child.stderr.on("data", chunk => { log = (log + chunk.toString()).slice(-8192); });
  const completed = new Promise((accept, reject) => {
    child.on("error", reject);
    child.on("close", code => code === 0 ? accept() : reject(Error(`${path} failed to compile: ${log}`)));
  });
  try { await Promise.all([pipeline(child.stdout, createWriteStream(glb)), completed]); }
  catch (error) { child.kill(); await completed.catch(() => {}); throw error; }
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(glb)) hash.update(chunk);
  return { glb, file: hash.digest("hex") + ".glb" };
}

export async function publishModelLibrary(input, output, cli = process.env.STUDIO_CLI ?? "superspec-studio", variants = []) {
  const source = JSON.parse(await readFile(input, "utf8"));
  checkPrefab(source, input);
  const directory = resolve(dirname(input));
  const sources = modelSources(source);
  for (const variant of variants) {
    const prefab = JSON.parse(await readFile(variant, "utf8"));
    checkPrefab(prefab, variant);
    for (const [key, model] of modelSources(prefab)) {
      if (!model.src.startsWith("@") && directory !== resolve(dirname(variant))) {
        throw Error("Variants with local model sources must share the base prefab directory.");
      }
      sources.set(key, model);
    }
  }
  const assets = new Map(libraryAssets().map(({ key, path }) => [key, path]));
  await mkdir(output, { recursive: true });
  const tmp = await mkdtemp(join(output, ".model-build-"));
  try {
    const models = {};
    for (const [key, model] of sources) {
      const {src}=model;
      let path;
      if (src.startsWith("@")) path = assets.get(src);
      else {
        path = resolve(directory, src);
        const local = relative(directory, path);
        if (local.startsWith("..") || isAbsolute(local)) throw Error(`Model source leaves the project: ${src}`);
      }
      if (!path) throw Error(`Unknown model ${src}.`);
      const { glb, file } = await exportModel(cli, path, model, tmp);
      await rename(glb, join(output, file));
      models[key] = file;
    }
    const name = join(output, "model-library.json");
    const entry = join(tmp, randomUUID() + ".json");
    await writeFile(entry, JSON.stringify({ format: "studiospec-model-library", version: 1, prefab: source, models }));
    await rename(entry, name);
    return name;
  } finally { await rm(tmp, { recursive: true, force: true }); }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [input, flag, output, ...options] = process.argv.slice(2);
  if (!input || flag !== "--out" || !output || options.length % 2 || options.some((v,i) => i % 2 === 0 && v !== "--include")) {
    throw Error("Usage: node tools/publish-model-library.mjs source.prefab.json --out directory [--include variant.prefab.json ...]");
  }
  console.log(await publishModelLibrary(input, output, undefined, options.filter((_,i) => i % 2 === 1)));
}
