import { readFile, writeFile } from "node:fs/promises";
import { parcelMapAml } from "./aml-output.mjs";
import { readParcelManifest } from "./parcel-input.mjs";

try {
  const [source, target, ...extra] = process.argv.slice(2);
  if (!source || !target || extra.length) throw Error("Usage: node tools/plaza-generator/export-parcels.mjs parcels.json site.aml");
  const manifest = readParcelManifest(await readFile(source, "utf8"));
  await writeFile(target, parcelMapAml(manifest));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
