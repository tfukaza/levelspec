import { readFile, stat } from "node:fs/promises";
import { basename, dirname, extname, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { cityCompanionUris, localPath, readCityEntry } from "../world-delivery/city-data-textures.mjs";
import { copyImmutable, writeImmutable } from "./immutable-file.mjs";

const jsonBytes = value => Buffer.from(JSON.stringify(value) + "\n");

async function collect(files, from, to) {
  if (files.has(to)) {
    if (files.get(to).from !== from) throw Error(`Conflicting map asset at ${to}.`);
    return;
  }
  const size = (await stat(from)).size;
  files.set(to, { from, size });
  const kind = extname(from).toLowerCase();
  if (![".glb", ".gltf", ".json"].includes(kind)) return;
  const bytes = await readFile(from);
  const document = kind === ".glb" ? readCityEntry(bytes).json : JSON.parse(bytes);
  const uris = kind === ".json" ? new Set() : cityCompanionUris(document);
  const { architecture, nodeProvenance, gameObjects } = kind === ".json" ? {} : document.extras?.superspec ?? {};
  // Walk runtime URI fields too: a resource URL need not have an extension.
  // Embedded authoring source can describe assets already compiled into the GLB.
  function findUris(value) {
    if (!value || typeof value !== "object" || value === architecture || value === nodeProvenance || value === gameObjects) return;
    if (typeof value.uri === "string" && !/^data:/i.test(value.uri)) uris.add(value.uri);
    for (const child of Object.values(value)) findUris(child);
  }
  findUris(document);
  for (const uri of uris) {
    await collect(files, localPath(dirname(from), uri), localPath(dirname(to), uri));
  }
}
/** A tier is independently downloadable. Count each map-owned path once,
 * including deferred GPU buffers, authored LOD resources and gameplay assets. */
export async function stageGameBundle(bakedDirectory, visual, maxBytes, { navigation, validation, enforceBudget = true } = {}) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw Error("Expected a positive whole-map byte budget.");
  const baked = resolve(bakedDirectory), output = dirname(resolve(visual));
  const game = JSON.parse(await readFile(join(baked, "game.json"), "utf8"));
  if (game?.version !== 1) throw Error("Expected a version 1 game manifest.");
  const files = new Map();
  const entry = basename(visual);
  await collect(files, resolve(visual), resolve(visual));
  const gameplayRefs = [game.collision, ...(game.assets ?? [])];
  if (game.navigation) gameplayRefs.push(game.navigation);
  if (game.validation) gameplayRefs.push(game.validation);
  for (const ref of gameplayRefs) await collect(files, localPath(baked, ref), localPath(output, ref));
  if (navigation) {
    if (game.navigation && resolve(navigation) !== localPath(baked, game.navigation)) {
      throw Error("The source game already declares a different navigation asset.");
    }
    game.navigation ??= basename(navigation);
    await collect(files, resolve(navigation), localPath(output, game.navigation));
  }
  const generated = new Map();
  if (!game.validation) {
    if (validation === undefined) validation = JSON.parse(await readFile(join(baked, "manifest.json"), "utf8")).validation;
    if (validation) {
      game.validation = "validation.json";
      generated.set(join(output, game.validation), jsonBytes(validation));
    }
  }
  game.visual = entry;
  const gamePath = join(output, "game.json");
  generated.set(gamePath, jsonBytes(game));
  for (const [path, bytes] of generated) {
    if (files.has(path)) throw Error(`Gameplay record collides with referenced map asset ${path}.`);
    files.set(path, { size: bytes.length });
  }
  const sizes = [...files].map(([file, { size }]) => ({ file: relative(output, file).replaceAll("\\", "/"), bytes: size }))
    .sort((a, b) => b.bytes - a.bytes || a.file.localeCompare(b.file));
  const bytes = sizes.reduce((sum, file) => sum + file.bytes, 0);
  if (enforceBudget && bytes > maxBytes) {
    const largest = sizes.slice(0, 6).map(entry => `${entry.file} (${entry.bytes})`).join(", ");
    throw Error(`Complete map needs ${bytes} bytes, exceeding the ${maxBytes}-byte budget. Largest files: ${largest}.`);
  }
  // Publish the game manifest only after every declared asset is available.
  for (const [destination, { from, size }] of files) {
    if (!from) continue;
    if (from !== destination) await copyImmutable(from, destination);
    if ((await stat(destination)).size !== size)
      throw Error(`Map asset changed size during publication: ${destination}`);
  }
  for (const [path, data] of generated) await writeImmutable(path, data);
  return { entry: "game.json", bytes, maxBytes, files: sizes };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { "max-bytes": { type: "string" }, navigation: { type: "string" } } });
  if (positionals.length !== 2 || !values["max-bytes"]) throw Error("Usage: node game-bundle.mjs BAKED_DIR TIER/scene.glb --max-bytes 32000000 [--navigation FILE]");
  console.log(JSON.stringify(await stageGameBundle(...positionals, Number(values["max-bytes"]), { navigation: values.navigation }), null, 2));
}
