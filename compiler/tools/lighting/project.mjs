import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { resolveStudioPostProcessing, studioPostProcessingAsset } from "../../browser/model/studio-post-processing.ts";
import { readWorldProjectSettings, worldProjectSettingsAsset } from "../../browser/model/world-project-settings.ts";
import { readGraphicsDelivery, graphicsDeliveryAsset } from "../delivery/graphics-delivery.mjs";
import { discardPublicationStaging, renameForPublication } from "../delivery/immutable-file.mjs";

export const projectEntry = "project.studio.json";
const compositionName = ".superspec-composition.json";
const lightingPath = /^builds\/[a-f0-9-]+\/lighting\.json$/;
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const sourceHash = bytes => hash(bytes.toString("utf8").replace(/^\ufeff/, "").replace(/\r\n?/g, "\n"));
const localPath = (root, name) => {
  if (typeof name !== "string" || name.includes("\\") || name.includes(":")
    || name.split("/").some(part => !part || part === "." || part === ".." || /[. ]$/.test(part)))
    throw Error(`Invalid Studio project path ${name}.`);
  return resolve(root, name);
};

export async function projectInputs(input) {
  const root = dirname(resolve(input));
  if (!input.endsWith(".studio.json")) return { source: resolve(input) };
  const record = await readStudioProject(input);
  const source = localPath(root, record.entry);
  const composition = record.composition && localPath(root, record.composition);
  if (composition && composition !== localPath(dirname(source), compositionName))
    throw Error("The Studio composition must be beside the AML.");
  const assets = Object.fromEntries(Object.entries(record.assets).map(([key, value]) => {
    const file = localPath(root, value);
    if (file !== localPath(dirname(source), key)) throw Error(`Studio companion ${key} must keep its path relative to the AML.`);
    return [key, file];
  }));
  const actualRoot = await realpath(root);
  await Promise.all([source, ...(composition ? [composition] : []), ...Object.values(assets)].map(async file => {
    const path = relative(actualRoot, await realpath(file));
    if (isAbsolute(path) || path.split(/[\\/]/)[0] === "..") throw Error(`Studio input escapes the project folder: ${file}.`);
  }));
  const profile = assets[studioPostProcessingAsset];
  const postProcessing = resolveStudioPostProcessing(profile ? "" : await readFile(source, "utf8"), profile && await readFile(profile));
  const deliveryInput = assets[graphicsDeliveryAsset] && await readFile(assets[graphicsDeliveryAsset]);
  const graphicsDelivery = deliveryInput && readGraphicsDelivery(deliveryInput);
  const settings = assets[worldProjectSettingsAsset];
  const { lodPolicy } = readWorldProjectSettings(settings && await readFile(settings));
  return { source, composition, lodPolicy, bakeInput: composition ? input : source, assets, record, postProcessing, graphicsDelivery,
    deliveryHash: deliveryInput && hash(deliveryInput) };
}

async function readStudioProject(input) {
  const record = JSON.parse(await readFile(input, "utf8"));
  if (record.schemaVersion !== 1 || record.kind !== "world" || (record.lighting !== null && !lightingPath.test(record.lighting))
    || (record.composition !== undefined && (typeof record.composition !== "string" || !record.composition))
    || !record.assets || typeof record.assets !== "object" || Array.isArray(record.assets))
    throw Error("Unsupported World Studio project.");
  return record;
}

export async function latestProjectLighting(directory) {
  const project = await projectInputs(join(directory, projectEntry));
  if (!project.record.lighting) return { project };
  const latest = JSON.parse(await readFile(join(directory, project.record.lighting), "utf8"));
  if (latest.version !== 1 || latest.generation + "/lighting.json" !== project.record.lighting || !latest.inputs || !latest.tiers)
    throw Error(`Invalid lighting record in ${directory}.`);
  return { project, latest };
}

/** Publish both source and lighting references through one short, atomic project transaction. */
export async function updateStudioProject(directory, select) {
  const lock = join(directory, ".project-commit");
  for (let attempt = 0; ; attempt++) {
    try { await mkdir(lock); break; }
    catch (error) {
      if (error.code !== "EEXIST" || attempt === 100) throw error;
      await delay(25);
    }
  }
  try {
    const path = join(directory, projectEntry);
    const current = await readStudioProject(path).catch(error => {
      if (error.code !== "ENOENT") throw error;
    });
    const record = select(current);
    const staged = join(lock, projectEntry);
    await writeFile(staged, JSON.stringify(record, null, 2) + "\n");
    await renameForPublication(staged, path);
    return record;
  } finally {
    await discardPublicationStaging(lock);
  }
}

export async function matchesLightingFiles({ source, composition, assets }, inputs) {
  if (sourceHash(await readFile(source)) !== inputs.source) return false;
  if ((composition && hash(await readFile(composition))) !== (inputs.composition ?? undefined)) return false;
  for (const [name, digest] of Object.entries(inputs.companions)) {
    if (!Object.hasOwn(assets, name) || hash(await readFile(assets[name])) !== digest) return false;
  }
  return true;
}

export async function matchesProjectLighting(project, inputs) {
  const source = project.assets[worldProjectSettingsAsset];
  const { lodPolicy } = readWorldProjectSettings(source && await readFile(source));
  return JSON.stringify(lodPolicy) === JSON.stringify(inputs.lodPolicy)
    && Object.hasOwn(project.assets, graphicsDeliveryAsset) === Object.hasOwn(inputs.companions, graphicsDeliveryAsset)
    && await matchesLightingFiles(project, inputs);
}

/** Write the editable revision first, then replace the small project entry. */
export async function saveStudioProject({ source, composition, assets }, out, inputs, lighting, expectedEntry) {
  await mkdir(out, { recursive: true });
  const work = await mkdtemp(join(out, ".save-"));
  const generation = "sources/" + randomUUID();
  const used = inputs?.companions ?? {};
  let preview;
  try {
    const staged = join(work, "source");
    await mkdir(staged);
    const sourceName = ".superspec-scene.aml";
    const data = await readFile(source);
    if (inputs && sourceHash(data) !== inputs.source)
      throw Error("The scene changed before the lighting build could be saved.");
    await writeFile(join(staged, sourceName), data, { flag: "wx" });
    const record = { schemaVersion: 1, kind: "world", entry: `${generation}/${sourceName}`, assets: {} };
    if (composition) {
      const document = await readFile(composition);
      if (inputs && hash(document) !== inputs.composition)
        throw Error("The composition changed before the lighting build could be saved.");
      await writeFile(join(staged, compositionName), document, { flag: "wx" });
      record.composition = `${generation}/${compositionName}`;
    }
    const files = new Map(Object.entries(assets ?? {}));
    for (const name of Object.keys(used)) if (!files.has(name)) files.set(name, localPath(dirname(source), name));
    for (const [name, file] of files) {
      const destination = localPath(staged, name);
      await mkdir(dirname(destination), { recursive: true });
      // Preserve binary companions byte-for-byte and refuse to replace the reserved AML entry.
      await copyFile(file, destination, constants.COPYFILE_EXCL);
      if (Object.hasOwn(used, name) && hash(await readFile(destination)) !== used[name])
        throw Error(`Companion ${name} changed before the lighting build could be saved.`);
      Object.defineProperty(record.assets, name, { value: `${generation}/${name}`, enumerable: true });
    }
    if (inputs) {
      const settingsPath = files.has(worldProjectSettingsAsset) && localPath(staged, worldProjectSettingsAsset);
      const { lodPolicy } = readWorldProjectSettings(settingsPath ? await readFile(settingsPath) : undefined);
      if (JSON.stringify(lodPolicy) !== JSON.stringify(inputs.lodPolicy))
        throw Error("The project LOD policy changed while publishing. Build the current project again.");
    }
    await mkdir(join(out, "sources"), { recursive: true });
    await renameForPublication(staged, join(out, generation));
    preview = join(out, generation);
    const saved = await updateStudioProject(out, previous => {
      if (expectedEntry !== undefined && (previous?.entry ?? null) !== expectedEntry)
        throw Error("Saved sources changed while lighting was building. Build the current project again.");
      return { ...record, lighting: lighting ?? previous?.lighting ?? null };
    });
    preview = undefined;
    return saved;
  } finally {
    if (preview) await discardPublicationStaging(preview);
    await discardPublicationStaging(work);
  }
}

export async function currentProjectEntry(directory) {
  try { return (await readStudioProject(join(directory, projectEntry))).entry; }
  catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

/** Stage a standalone Studio bundle as a folder snapshot for the same native publisher. */
export async function withProjectInput(input, output, operation) {
  if (!/\.studio\.(json|zip)$/i.test(input) && !/\.project\.json$/i.test(input)) return operation(input);
  const json = !/\.zip$/i.test(input);
  const bytes = await readFile(input);
  const record = json ? JSON.parse(bytes.toString("utf8")) : undefined;
  if (record?.schemaVersion === 1 && !Object.hasOwn(record, "modules")) return operation(input);
  if (resolve(input) === join(resolve(output), projectEntry))
    throw Error("Choose an --out folder for the standalone composition.");
  const { openWorldDraft } = await import("../../editor/studio/project.ts");
  const draft = await openWorldDraft(new Blob([bytes]));
  const folder = await mkdtemp(join(tmpdir(), "superspec-studio-"));
  try {
    const directory = join(folder, "inputs");
    await mkdir(directory);
    const entry = "inputs/.superspec-scene.aml";
    const composition = "inputs/" + compositionName;
    await writeFile(join(folder, entry), draft.source);
    await writeFile(join(folder, composition), draft.composition);
    const assets = Object.create(null);
    for (const [name, data] of Object.entries(draft.assets)) {
      if (name.startsWith("@")) throw Error(`Invalid Studio companion ${name}.`);
      const target = localPath(directory, name);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, data, { flag: "wx" });
      assets[name] = "inputs/" + name;
    }
    const path = join(folder, projectEntry);
    await writeFile(path, JSON.stringify({ schemaVersion: 1, kind: "world", entry, composition, assets, lighting: null }));
    return await operation(path);
  } finally {
    await discardPublicationStaging(folder);
  }
}
