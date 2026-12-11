import { readArchive, writeArchive } from "@superspec/studio/archive";
import { MAX_COMPANION_BYTES, MAX_COMPANIONS, MAX_FILE_BYTES, MAX_PROJECT_FILE_BYTES } from "../browser/model/limits.ts";

export type LevelSource = { source: string; assets: Record<string, Uint8Array> };
const entryName = "project.studio.json";
const directory = "sources/authored/";

type WorldManifest = {
  schemaVersion: 1; kind: "world"; entry: string; assets: Record<string, string>;
  composition?: string; lighting: string | null;
};

/** Admit portable project-relative paths, including sources in the root of an unpacked project. */
function isSourcePath(path: unknown): path is string {
  return typeof path === "string" && path.split("/").every(part => part && !/[\\:]|[. ]$/.test(part));
}

/** Admit the same versioned world manifest for static hosting, folder import and archive import. */
export function worldManifest(value: unknown): WorldManifest {
  const record = value as Partial<WorldManifest> | null;
  if (!record || record.schemaVersion !== 1 || record.kind !== "world" || !isSourcePath(record.entry)
    || (record.lighting !== null && !/^builds\/[a-f0-9-]+\/lighting\.json$/.test(record.lighting ?? ""))
    || (record.composition !== undefined && !isSourcePath(record.composition))
    || !record.assets || typeof record.assets !== "object" || Array.isArray(record.assets)
    || Object.keys(record.assets).length > MAX_COMPANIONS || !Object.values(record.assets).every(isSourcePath)) {
    throw Error("Unsupported World Studio project or invalid source path.");
  }
  return record as WorldManifest;
}

/** ZIP the editable AML and original companions in the same directory layout the CLI opens. */
export function saveLevelSource({source, assets}: LevelSource): Blob {
  const encoder = new TextEncoder();
  const scene = encoder.encode(source);
  const names = Object.keys(assets).sort();
  let total = scene.length;
  if (names.length > MAX_COMPANIONS || scene.length > MAX_FILE_BYTES) throw Error("Level sources exceed project limits.");
  const paths: Record<string, string> = Object.create(null);
  const entries = names.map((name, i) => {
    const bytes = assets[name];
    total += bytes.length;
    if (bytes.length > MAX_FILE_BYTES || total > MAX_COMPANION_BYTES) throw Error("Level sources exceed project limits.");
    // The manifest keeps logical asset names independent of portable on-disk filenames.
    const basename = name.split("/").at(-1) ?? "";
    const label = basename.replace(/[^\w. -]/g, "_").slice(0, 80).replace(/[. ]+$/, "");
    paths[name] = directory + "assets/" + i + (label ? "-" + label : "");
    return {name: paths[name], bytes};
  });
  const entry = directory + "scene.aml";
  const manifest: WorldManifest = {schemaVersion:1, kind:"world", entry, assets:paths, lighting:null};
  return writeArchive([{name:entryName, bytes:encoder.encode(JSON.stringify(manifest, null, 2) + "\n")}, {name:entry,bytes:scene}, ...entries]);
}

/** Read only the manifest's current revision. A staged folder may contain older sources and lighting bakes. */
export async function loadLevelSource(manifestFile: Blob, read: (path: string) => Blob | undefined, current: () => boolean): Promise<LevelSource> {
  if (manifestFile.size > MAX_FILE_BYTES) throw Error("World Studio manifest exceeds the file limit.");
  const manifest = worldManifest(JSON.parse(await manifestFile.text()));
  if (manifest.composition) throw Error("Open this composed project in Scene projects to edit its additional placed models.");
  let total = 0;
  function sourceFile(path: string) {
    if (!current()) throw new DOMException("Project opening superseded.", "AbortError");
    const file = read(path);
    if (!file) throw Error("Missing World Studio source " + path);
    total += file.size;
    if (file.size > MAX_FILE_BYTES || total > MAX_COMPANION_BYTES) throw Error("Level sources exceed project limits.");
    return file;
  }
  const source = await sourceFile(manifest.entry).text();
  const assets: LevelSource["assets"] = Object.create(null);
  for (const [name, path] of Object.entries(manifest.assets)) assets[name] = new Uint8Array(await sourceFile(path).arrayBuffer());
  if (!current()) throw new DOMException("Project opening superseded.", "AbortError");
  return {source, assets};
}

/** Open a saved Level Builder source ZIP using the engine's bounded archive reader. */
export async function openLevelArchive(file: File, current: () => boolean): Promise<LevelSource> {
  if (file.size > MAX_PROJECT_FILE_BYTES) throw Error("Level source archive exceeds the project file limit.");
  let total = 0;
  const entries = await readArchive(file, (_name, size) => {
    if (!current()) throw new DOMException("Project opening superseded.", "AbortError");
    total += size;
    if (size > MAX_FILE_BYTES || total > MAX_PROJECT_FILE_BYTES) throw Error("Level source archive exceeds project limits.");
  });
  const read = (path: string) => {
    const bytes = entries.get(path);
    return bytes && new Blob([bytes as Uint8Array<ArrayBuffer>]);
  };
  const manifest = read(entryName);
  if (!manifest) throw Error("The archive has no project.studio.json.");
  return loadLevelSource(manifest, read, current);
}
