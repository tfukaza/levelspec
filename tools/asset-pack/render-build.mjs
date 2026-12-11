import { readFile, realpath } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { latestProjectLighting, matchesProjectLighting } from "../../compiler/tools/lighting/project.mjs";
import { matchesCatalogInputs, nativeExecutable, reviewBuild } from "../../compiler/tools/native-executable.mjs";
import { cityCompanionUris, readCityEntry, entryBytes } from "../../compiler/tools/delivery/visual-entry.mjs";
import { annotateBuildingGroups } from "./building-groups.mjs";

/** An editable compilation can reuse a generation only if both ends of compilation see its inputs. */
export async function currentRenderGeneration(input, executable = nativeExecutable("levelspec-compiler", process.env.LEVELSPEC_CLI)) {
  const directory = await realpath(dirname(input));
  const {project, latest} = await latestProjectLighting(directory);
  if (!latest?.inputs.compilerBuild || latest.inputs.compilerBuild !== await reviewBuild(executable).catch(() => undefined) ||
      !await matchesProjectLighting(project, latest.inputs) || !await matchesCatalogInputs(executable, latest.inputs.catalog))
    return;
  return latest;
}

/** Collect the exact portable paths from the GLB, including deferred textures and paged geometry. */
export async function readRenderTiers(input, executable, expectedGeneration) {
  const latest = await currentRenderGeneration(input, executable);
  if (!latest || (expectedGeneration && latest.generation !== expectedGeneration)) return;
  const directory = await realpath(dirname(input));
  async function readLocal(path) {
    const file = await realpath(path);
    const local = relative(directory, file);
    if (local === ".." || local.startsWith(".." + sep) || isAbsolute(local)) throw Error("Render build escapes the project directory.");
    return readFile(file);
  }
  const tiers = {};
  for (const tier of ["very-low", "low", "medium", "high"]) {
    if (!Object.hasOwn(latest.tiers, tier)) continue;
    if (latest.tiers[tier] !== "tiers/" + tier + "/scene.glb") throw Error("Unexpected render build entry for " + tier);
    const model = resolve(directory, latest.generation, latest.tiers[tier]);
    const bytes = await readLocal(model);
    const {json, tail, compactProvenance} = readCityEntry(bytes);
    const annotated = annotateBuildingGroups(json);
    const files = {"scene.glb":annotated ? entryBytes(json, tail, {compactProvenance}) : bytes};
    for (const uri of cityCompanionUris(json)) {
      if (uri.split("/").some(part => !part || part === "." || part === "..") || /[:\\]/.test(uri))
        throw Error("Invalid render build companion " + uri);
      files[uri] = await readLocal(resolve(dirname(model), uri));
    }
    tiers[tier] = files;
  }
  return Object.keys(tiers).length ? tiers : undefined;
}
