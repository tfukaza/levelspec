import { readFile, writeFile, rename, rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { BuildRegistry } from "./src/build.ts";
import { generators as builtins } from "../plugins/generators.ts";

/** Development tool. A registry module is executable project code selected by the CLI caller. */
async function main(args) {
  const [input, flag, output, registryFlag, registryPath] = args;
  if (!input || flag !== "--out" || !output || (args.length !== 3 && !(args.length === 5 && registryFlag === "--registry"))) {
    throw new Error("Usage: levelspec-compiler object-build request.json --out object.prefab.json [--registry project.mjs]");
  }
  const generators = new Map(builtins);
  if (registryPath) {
    const { generators: project } = await import(pathToFileURL(resolve(registryPath)).href);
    if (!(project instanceof Map)) throw new Error("Project registry must export a generators Map");
    for (const [key, generator] of project) {
      if (typeof key !== "string" || typeof generator !== "function" || generators.has(key)) throw new Error(`Invalid or duplicate generator: ${key}`);
      generators.set(key, generator);
    }
  }
  const request = JSON.parse(await readFile(input, "utf8"));
  const prefab = await new BuildRegistry(generators).build(request);
  const tmp = resolve(output) + "." + randomUUID() + ".tmp";
  try {
    await writeFile(tmp, JSON.stringify(prefab) + "\n", {flag:"wx"});
    await rename(tmp, resolve(output));
  } finally { await rm(tmp, {force:true}); }
}
try { await main(process.argv.slice(2)); }
catch (error) { console.error(error.message); process.exitCode = 1; }
