import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { parseCameraSequence, sequenceCompanions } from "../browser/model/camera-sequence.ts";
import { readWorldProjectSettings, worldProjectSettingsAsset } from "../browser/model/world-project-settings.ts";
import { latestProjectLighting, projectEntry, saveStudioProject } from "./lighting/project.mjs";

const [entry, filename, extra] = process.argv.slice(2);
if (!entry || !filename || extra || basename(entry) !== projectEntry)
  throw Error("Usage: node tools/studio-camera-sequence.mjs PROJECT.studio.json SEQUENCE.json");
const directory = dirname(resolve(entry));
const { project, latest } = await latestProjectLighting(directory);
const sequence = parseCameraSequence(JSON.parse(await readFile(filename, "utf8")));
const settingsFile = project.assets[worldProjectSettingsAsset];
const settings = readWorldProjectSettings(settingsFile && await readFile(settingsFile));
const companions = await realpath(dirname(resolve(filename)));
for (const key of sequenceCompanions(sequence)) {
  if (Object.hasOwn(project.assets, key)) continue;
  const path = await realpath(resolve(companions, key));
  const within = relative(companions, path);
  if (isAbsolute(within) || within.split(/[\\/]/)[0] === "..")
    throw Error(`Camera sequence companion ${key} is outside its source folder.`);
  project.assets[key] = path;
}
const temp = await mkdtemp(join(tmpdir(), "superspec-sequence-"));
try {
  const path = join(temp, worldProjectSettingsAsset);
  await writeFile(path, JSON.stringify({ ...settings, cameraSequence: sequence }, null, 2) + "\n");
  project.assets[worldProjectSettingsAsset] = path;
  // Camera work is independent of lighting. Preserve the current bake reference
  // and let the existing project transaction reject concurrent source edits.
  await saveStudioProject(project, directory, undefined, undefined, project.record.entry);
  console.log(JSON.stringify({ project: resolve(entry), sequence: sequence.id, generation: latest?.generation }));
} finally { await rm(temp, { recursive: true, force: true }); }
