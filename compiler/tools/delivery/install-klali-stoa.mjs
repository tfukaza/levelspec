import { deepStrictEqual } from "node:assert";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { copyImmutable, renameForPublication as renameEdition } from "./immutable-file.mjs";
import { stageGameBundle } from "./game-bundle.mjs";

/** Install a local visual edition after both phone bundles pass independently. */
export async function installKlaliStoa(tiers, klali) {
  const maps = resolve(klali, "public", "maps"), edition = "stoa-modern-industrial";
  const destination = join(maps, edition), marker = "installed-edition.json";
  const { STOA_BRUSH_LAYOUT } = await import(pathToFileURL(resolve(klali, "src/net/stoaBrush.ts")).href);
  const records = {}, deliveries = {};
  let collision;
  for (const tier of ["very-low", "low", "standard"]) {
    let dir = resolve(tiers, tier);
    if (tier === "standard") {
      const medium = resolve(tiers, "medium");
      if (await stat(medium).catch(error => { if (error.code !== "ENOENT") throw error; })) dir = medium;
    }
    const visual = join(dir, "scene.glb");
    const game = JSON.parse(await readFile(join(dir, "game.json"), "utf8"));
    if (game.version !== 1 || game.visual !== "scene.glb" || !game.navigation) throw Error(`${tier} has no complete Stoa game delivery.`);
    const receipt = await stageGameBundle(dir, visual, tier === "standard" ? Number.MAX_SAFE_INTEGER : 32_000_000);
    deepStrictEqual(JSON.parse(await readFile(join(dir, game.navigation), "utf8")), STOA_BRUSH_LAYOUT,
      `${tier} gameplay differs from the Stoa layout in this Klali checkout.`);
    const colliders = await readFile(join(dir, game.collision));
    if (collision && !collision.equals(colliders)) throw Error(`${tier} disagrees on canonical collision.`);
    collision = colliders;
    records[tier] = receipt.bytes;
    deliveries[tier] = { dir, files: receipt.files };
  }
  await mkdir(maps, { recursive: true });
  // Project file watchers can hold an entire staged directory open on Windows.
  // Use the system temporary directory when it permits a same-volume rename.
  const temporaryRoot = resolve(tmpdir());
  const stagingRoot = (await stat(temporaryRoot)).dev === (await stat(maps)).dev
    ? temporaryRoot : resolve(klali, "generated");
  await mkdir(stagingRoot, { recursive: true });
  const temporary = await mkdtemp(join(stagingRoot, ".stoa-stage-"));
  const staged = join(temporary, edition), previous = join(temporary, "previous");
  let preservePrevious = false;
  try {
    for (const [tier, { dir, files }] of Object.entries(deliveries)) {
      for (const { file } of files) await copyImmutable(join(dir, file), join(staged, tier, file));
    }
    const receipt = { edition, bytes: records };
    await writeFile(join(staged, marker), JSON.stringify(receipt, null, 2) + "\n");
    if (await stat(destination).catch(error => { if (error.code !== "ENOENT") throw error; })) {
      if (JSON.parse(await readFile(join(destination, marker), "utf8")).edition !== edition)
        throw Error(`Unrecognized edition directory ${destination}.`);
      await renameEdition(destination, previous);
      preservePrevious = true;
    }
    try { await renameEdition(staged, destination); }
    catch (error) {
      if (preservePrevious) { await renameEdition(previous, destination); preservePrevious = false; }
      throw error;
    }
    preservePrevious = false;
    return { ...receipt, destination };
  } finally {
    if (!preservePrevious && dirname(temporary) === stagingRoot && basename(temporary).startsWith(".stoa-stage-"))
      await rm(temporary, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (process.argv.length !== 4) throw Error("Usage: node install-klali-stoa.mjs TIERS_DIRECTORY KLALI_CHECKOUT");
  console.log(JSON.stringify(await installKlaliStoa(process.argv[2], process.argv[3]), null, 2));
}
