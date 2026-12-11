import { copyFile, mkdir, mkdtemp, readFile, realpath } from "node:fs/promises";
import { basename, dirname, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { copyImmutable, discardPublicationStaging, renameForPublication } from "../delivery/immutable-file.mjs";
import { findMaterialsCli, pngFilterCommands } from "../delivery/materials-cli.mjs";
import { cityCompanionUris, localPath, readCityEntry, realDestination } from "./city-data-textures.mjs";
import { publishMaterialPages } from "./material-pages.mjs";

async function copyCompanions(json, from, to) {
  for (const uri of cityCompanionUris(json)) {
    await copyImmutable(localPath(from, uri), localPath(to, uri));
  }
}

export async function stageMaterialPages(source, destination, cache, cli) {
  source = await realpath(source);
  const directory = await realDestination(dirname(resolve(destination)));
  destination = join(directory, basename(destination));
  const existing = await realpath(destination).catch(error => {
    if (error.code !== "ENOENT") throw error;
  });
  if (!relative(source, existing ?? destination)) throw Error("Choose a different destination from the source GLB.");
  await mkdir(directory, { recursive: true });
  const staging = await mkdtemp(join(directory, ".material-pages-"));
  try {
    const entry = join(staging, basename(destination));
    await copyFile(source, entry);
    await copyCompanions(readCityEntry(await readFile(entry)).json, dirname(source), staging);
    const report = await publishMaterialPages(entry, cache, cli);
    await copyCompanions(readCityEntry(await readFile(entry)).json, staging, directory);
    await renameForPublication(entry, destination);
    return { destination, ...report };
  } finally {
    await discardPublicationStaging(staging);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    out: { type: "string" }, cache: { type: "string" }, cli: { type: "string" },
  } });
  if (positionals.length !== 1 || !values.out) throw Error("Usage: node tools/world-delivery/stage-material-pages.mjs SOURCE.glb --out DESTINATION.glb [--cache DIR] [--cli PATH]");
  const cli = await findMaterialsCli(values.cli, pngFilterCommands);
  const result = await stageMaterialPages(positionals[0], values.out, resolve(values.cache ?? "generated/material-page-cache"), cli);
  for (const warning of result.imported?.warnings ?? []) console.warn(warning);
  console.log(JSON.stringify(result));
}
