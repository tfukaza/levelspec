/**
 * Times compact Draft edits of a project through the Wasm compiler the editor's worker runs:
 * an open, object moves, an unchanged source, a title change and an item resize.
 *
 *   ./tools/rust.ps1 wasm
 *   node --experimental-strip-types tools/perf/draft-edit.ts <scene.aml> [rounds]
 *
 * DRAFT_EDIT_SCENARIOS names a JSON file of setup edits and named edits, each built and restored.
 *
 * Each request clears and remounts its assets as the worker does. Shipped companions are read
 * from the engine's library roots; the files of the scene's folder are supplied with each request.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { initSync, Compiler, prepareTextures } from "../../generated/wasm/superspec_wasm.js";

const compilerRoot = fileURLToPath(new URL("../../", import.meta.url));
const scenePath = resolve(process.argv[2] ?? "");
const rounds = Number(process.argv[3] ?? 2);
if (!process.argv[2] || !existsSync(scenePath)) {
  console.error("Usage: node --experimental-strip-types tools/perf/draft-edit.ts <scene.aml> [rounds]");
  process.exit(2);
}
const project = dirname(scenePath);
const inventory = JSON.parse(readFileSync(resolve(compilerRoot, "crates/catalog/libraries.json"), "utf8")) as [string, string[]][];

/** The file behind a catalog key or an authored path, as the worker's library mount resolves it. */
function assetFile(name: string): string | undefined {
  const material = /^superspec-material:(.+)$/.exec(name)?.[1];
  const key = material ? `@standard/images/${material}` : name;
  for (const [library, roots] of inventory) {
    if (!key.startsWith(`@${library}/`)) continue;
    for (const root of roots) {
      const file = resolve(compilerRoot, "crates/engine/src", root, key.slice(library.length + 2));
      if (existsSync(file)) return file;
    }
  }
  const authored = resolve(project, name);
  return authored.startsWith(project) && existsSync(authored) ? authored : undefined;
}

initSync({ module: readFileSync(resolve(compilerRoot, "generated/wasm/superspec_wasm_bg.wasm")) });
const compiler = new Compiler();
const mounted = new Map<string, Uint8Array>();
let texturesReady = false;
let discovered: string | undefined;

async function mount(name: string): Promise<boolean> {
  if (mounted.has(name)) return false;
  const file = assetFile(name);
  if (!file) return false;
  if (!texturesReady && /\.(glb|gltf|ktx2)$/i.test(name)) {
    await prepareTextures();
    texturesReady = true;
  }
  mounted.set(name, readFileSync(file));
  return true;
}

/** One worker request: a fresh asset snapshot, dependency discovery, then the packet. */
async function edit(label: string, source: string, revision: number, base?: number): Promise<number> {
  const start = performance.now();
  // The worker replays completed discovery for a source with the same library inputs.
  const replay = discovered !== undefined && compiler.same_library_inputs(discovered, source);
  for (;;) {
    compiler.clear_assets();
    for (const [name, bytes] of mounted) compiler.set_asset(name, bytes);
    if (replay) break;
    const found = JSON.parse(compiler.draft_library_assets(source)) as string[] | { required: string[] };
    const required = Array.isArray(found) ? found : found.required;
    let added = false;
    for (const name of required) added = await mount(name) || added;
    if (!added) break;
  }
  discovered = source;
  const mountedAt = performance.now();
  let bytes: Uint8Array;
  for (;;) {
    try {
      bytes = compiler.preview_compact_packet(source, revision, base);
      break;
    } catch (error) {
      // An authored companion the discovery pass does not list is supplied on demand.
      const missing = /Asset (\S+) was not supplied/.exec(String(error))?.[1];
      if (!missing || !await mount(missing)) throw error;
      compiler.set_asset(missing, mounted.get(missing)!);
    }
  }
  const done = performance.now();
  // A rejected draft is an empty scene packet whose manifest carries the diagnostics.
  const text = bytes.length < 65536 ? new TextDecoder().decode(bytes) : "";
  const rejected = /"diagnostics":\[\{.*?\}\]/.exec(text)?.[0];
  if (rejected) throw Error(`${label} was rejected: ${rejected}`);
  console.log(`${label}: ${(done - start).toFixed(0)} ms (mount ${(mountedAt - start).toFixed(0)}, compile ${(done - mountedAt).toFixed(0)}), packet ${bytes.length} bytes`);
  return revision;
}

function replaced(source: string, from: string, to: string): string {
  if (!source.includes(from)) throw Error(`The scene has no ${from}.`);
  return source.replace(from, to);
}

// The editor supplies every file of an opened folder.
for (const entry of readdirSync(project, { withFileTypes: true })) {
  if (entry.isFile()) mounted.set(entry.name, readFileSync(resolve(project, entry.name)));
}
/** Named edits, such as `projects/open-park/draft-edits.json`: setup applies before the open. */
type Edit = { label?: string; from: string; to: string };
const scenarios = process.env.DRAFT_EDIT_SCENARIOS
  ? JSON.parse(readFileSync(resolve(process.env.DRAFT_EDIT_SCENARIOS), "utf8")) as { setup?: Edit[]; edits: Edit[] }
  : undefined;
const source = (scenarios?.setup ?? []).reduce(
  (text, step) => replaced(text, step.from, step.to),
  readFileSync(scenePath, "utf8").replace(/\r\n?/g, "\n"),
);
const moved = process.env.DRAFT_EDIT_MOVE?.split("=>") ?? [];
let revision = await edit("open", source, 1);
for (let round = 0; round < rounds && moved.length === 2; round++) {
  revision = await edit("move", replaced(source, moved[0], moved[1]), revision + 1, revision);
  revision = await edit("move back", source, revision + 1, revision);
}
revision = await edit("identical", source, revision + 1, revision);
const resized = process.env.DRAFT_EDIT_RESIZE?.split("=>") ?? [];
if (resized.length === 2) {
  revision = await edit("resize", replaced(source, resized[0], resized[1]), revision + 1, revision);
  revision = await edit("restore", source, revision + 1, revision);
}
for (const step of scenarios?.edits ?? []) {
  revision = await edit(step.label ?? step.from, replaced(source, step.from, step.to), revision + 1, revision);
  revision = await edit(`restore after ${step.label ?? step.from}`, source, revision + 1, revision);
}
console.log(`caches: ${compiler.cache_stats()}`);
