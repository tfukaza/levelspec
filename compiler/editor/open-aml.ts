import { MAX_COMPANION_BYTES, MAX_COMPANIONS, MAX_FILE_BYTES, megabytes } from "../browser/model/limits.ts";
import { loadLevelSource, openLevelArchive, type LevelSource } from "./level-source-project.ts";
export type AmlSelection = LevelSource;

/** Reads one AML entry and its relative companions without changing the editing session. */
export async function readAmlSelection(files: readonly File[], isCurrent: () => boolean): Promise<AmlSelection> {
  if (!files.length) throw new Error("Select an AML file or its containing folder.");
  if (files.length === 1 && /\.zip$/i.test(files[0].name)) return openLevelArchive(files[0], isCurrent);
  const paths = files.map(file => file.webkitRelativePath || file.name);
  const manifest = files.find(file => file.name === "project.studio.json"
    && (!file.webkitRelativePath || file.webkitRelativePath.split("/").length === 2));
  if (manifest) {
    const prefix = manifest.webkitRelativePath.slice(0, -manifest.name.length);
    const sources = new Map(paths.map((path, index) => [path, files[index]]));
    return loadLevelSource(manifest, path => sources.get(prefix + path), isCurrent);
  }
  const entries = paths.filter(path => /\.(aml|xml)$/i.test(path));
  const scenes = entries.filter(path => /(^|\/)scene\.aml$/i.test(path));
  const candidates = scenes.length ? scenes : entries;
  if (candidates.length !== 1) throw new Error("Select a folder with one scene.aml, or exactly one AML file.");
  return readSourceSelection(files, candidates[0], isCurrent);
}

/** Read the selected definition and carry companions relative to its containing directory. */
export async function readSourceSelection(files: readonly File[], entry: string, isCurrent: () => boolean): Promise<AmlSelection> {
  const paths = files.map(file => file.webkitRelativePath || file.name);
  if (!paths.includes(entry)) throw new Error("The selected source is missing.");
  const directory = entry.slice(0, entry.lastIndexOf("/") + 1);
  const assets: Record<string, Uint8Array> = Object.create(null);
  const names = new Set<string>();
  let total = 0;
  for (let i = 0; i < files.length; i++) {
    const path = paths[i];
    if (!path.startsWith(directory)) throw new Error(`Companion ${path} is outside the source folder.`);
    const name = path.slice(directory.length);
    if (!name || name.includes("\\") || name.includes(":") || name.split("/").some(part => !part || part === "." || part === "..")) {
      throw new Error(`Invalid companion path: ${path}.`);
    }
    if (names.has(name)) throw new Error(`Duplicate companion path: ${name}.`);
    names.add(name);
    if (files[i].size > MAX_FILE_BYTES) throw new Error(`${name} exceeds the ${megabytes(MAX_FILE_BYTES)} file limit.`);
    total += files[i].size;
  }
  if (files.length > MAX_COMPANIONS + 1 || total > MAX_COMPANION_BYTES) throw new Error(`Source selection exceeds ${MAX_COMPANIONS} companions or ${megabytes(MAX_COMPANION_BYTES)} in total.`);
  let source = "";
  for (let i = 0; i < files.length; i++) {
    if (!isCurrent()) throw new DOMException("AML selection superseded.", "AbortError");
    if (paths[i] === entry) source = await files[i].text();
    else assets[paths[i].slice(directory.length)] = new Uint8Array(await files[i].arrayBuffer());
    if (!isCurrent()) throw new DOMException("AML selection superseded.", "AbortError");
  }
  return { source, assets };
}
