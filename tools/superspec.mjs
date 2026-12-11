import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repository = fileURLToPath(new URL("../", import.meta.url));

/** Verifies source and distribution identity before selecting any implementation artifact. */
export async function verifyEngine({ allowOverride = true } = {}) {
  const pinPath = resolve(repository, "superspec.lock.json");
  let pin;
  try {
    pin = JSON.parse(await readFile(pinPath, "utf8"));
  } catch (error) {
    throw new Error(`Cannot read SuperSpec pin ${pinPath}: ${error.message}`);
  }
  if (pin?.schemaVersion !== 1 || typeof pin.path !== "string" || !pin.path
      || typeof pin.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(pin.sha256)) {
    throw new Error(`Invalid SuperSpec pin ${pinPath}.`);
  }
  const root = resolve(repository, allowOverride && process.env.SUPERSPEC_ROOT || pin.path);
  let distribution;
  let actual;
  try {
    distribution = JSON.parse(await readFile(resolve(root, "superspec.manifest.json"), "utf8"));
    const { sourceManifest } = await import(pathToFileURL(resolve(root, "tools/source-manifest.mjs")).href);
    actual = await sourceManifest(root);
  } catch (error) {
    throw new Error(`Cannot verify SuperSpec at ${root}: ${error.message}`);
  }
  if (distribution?.schemaVersion !== 1 || distribution.sha256 !== pin.sha256
      || actual?.sha256 !== pin.sha256) {
    throw new Error(`SuperSpec at ${root} differs from the pinned source distribution. Review the source changes and update the distribution manifest and LevelSpec pin together.`);
  }
  return { root, sha256: actual.sha256 };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv[2] !== "verify") throw Error("Usage: node tools/superspec.mjs verify");
    console.log("SuperSpec " + (await verifyEngine()).sha256);
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
