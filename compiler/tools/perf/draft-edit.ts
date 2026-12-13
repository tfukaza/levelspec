/**
 * Times compact Draft edits of a project through the Wasm compiler the editor's worker runs:
 * an open, object moves, an unchanged source, a title change and an item resize.
 *
 *   ./tools/rust.ps1 wasm
 *   node --experimental-transform-types tools/perf/draft-edit.ts <scene.aml> [rounds]
 *
 * DRAFT_EDIT_SCENARIOS names a JSON file of setup edits and named edits, each built and restored.
 * DRAFT_EDIT_VERIFY=1 applies every update of the run to one client, as the editor does, and compares the scene it holds
 * after each with a full packet of the same source from a second compiler (so the first keeps its base throughout).
 * Edits send their findings and architecture context in a settle update after the preview, as the editor's worker
 * does; the run times each separately, and DRAFT_EDIT_VERIFY compares the preview without those and the settled scene
 * with them. DRAFT_EDIT_DEFER=0 builds them into each preview instead. DRAFT_EDIT_SKIP_SETTLE=1 leaves every other
 * preview unsettled, as an edit that cancels the settle before it does.
 *
 * Each request clears and remounts its assets as the worker does. Shipped companions are read
 * from the engine's library roots; the files of the scene's folder are supplied with each request.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { initSync, Compiler, prepareTextures, memory_stats } from "../../generated/wasm/superspec_wasm.js";
import { SceneUpdates } from "../../browser/model/updates.ts";
import type { ScenePacket } from "../../browser/model/packet.ts";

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
// DRAFT_EDIT_FLAT=1 sends each update as one flat scene, as before chunked updates.
if (process.env.DRAFT_EDIT_FLAT) compiler.set_flat_draft(true);
compiler.set_deferred(process.env.DRAFT_EDIT_DEFER !== "0");
const mounted = new Map<string, Uint8Array>();
let texturesReady = false;
let discovered: string | undefined;

async function mount(name: string): Promise<boolean> {
  if (mounted.has(name)) return false;
  const file = assetFile(name);
  if (!file) return false;
  if (!texturesReady && /\.(glb|gltf|ktx2)$/i.test(name)) {
    await prepareTextures();
    await referenceModule?.prepareTextures();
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
  console.log(`  ${breakdown(bytes)}`);
  console.log(`  ${memory()}`);
  // The worker posts the preview, then settles its findings and context.
  let settled: Uint8Array | undefined;
  const settling = compiler.preview_settling();
  if (settling && process.env.DRAFT_EDIT_SKIP_SETTLE && revision % 2 === 0) console.log("  settle skipped");
  else if (settling) {
    const settleStart = performance.now();
    settled = compiler.preview_settle_packet();
    if (!settled) throw Error(`${label}: a settling preview had nothing to settle.`);
    console.log(`  settle: ${(performance.now() - settleStart).toFixed(0)} ms, packet ${settled.length} bytes, ${memory()}`);
  }
  if (process.env.DRAFT_EDIT_VERIFY) verify(label, bytes, settling, settled, source, revision);
  return revision;
}

/** The editor compiler's memory after a build: its linear memory, and with a Wasm module built with the
 * `alloc-stats` feature the heap held and its peak since the last report. */
function memory(): string {
  const { linear, heap, peak } = JSON.parse(memory_stats(true)) as { linear: number; heap: number | null; peak: number | null };
  const mb = (bytes: number) => `${(bytes / 1048576).toFixed(0)} MB`;
  return `memory: linear ${mb(linear)}${heap === null ? "" : `, heap ${mb(heap)} (peak ${mb(peak!)})`}`;
}

/** Splits a compact packet into its header, batch channels and the rest (mesh and image data). */
function breakdown(bytes: Uint8Array): string {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 8 || view.getUint32(0) !== 0x4c535532) return "not a compact update";
  const size = view.getUint32(4, true);
  const header = JSON.parse(new TextDecoder().decode(bytes.subarray(8, 8 + size)));
  const c = header.manifest?.batchCounts;
  const spans = header.batchSpans as [number, number][] | null;
  // A keyed update carries listed meshes and every instance; its size is the payload left after scene meshes.
  if (header.batchMeshes) {
    // Instance sets the base holds: unchanged ([base]) or sending rows ([base, kept, changed]); the rest travel whole.
    const travel = (header.batchInstances ?? []) as (null | unknown[])[];
    const same = travel.filter(entry => entry?.length === 1).length;
    const rowSets = travel.filter(entry => entry?.length === 3) as [number, unknown[], unknown[]][];
    const rows = rowSets.length ? `, ${same} sets unchanged, ${rowSets.length} sending ${rowSets.reduce((n, entry) => n + entry[2].length, 0)} rows` : same ? `, ${same} sets unchanged` : "";
    return `header ${(size / 1e6).toFixed(2)} MB (batch records ${(JSON.stringify(header.batches).length / 1e6).toFixed(2)} MB, mesh records ${(JSON.stringify(header.meshRecords ?? header.meshRows ?? header.meshChanges).length / 1e6).toFixed(2)} MB), keyed batches with ${header.batchMeshes.length} new meshes${rows} and payload ${((bytes.length - 8 - size) / 1e6).toFixed(2)} MB`;
  }
  const batches = spans ? 4 * spans.reduce((sum, span) => sum + span[1], 0)
    : c ? 4 * (c.vertices * 11 + c.indices + c.instances * 10 + c.values * 4 + c.tints * 3 + (c.attributes ?? 0)) : 0;
  const mb = (n: number) => `${(n / 1e6).toFixed(2)} MB`;
  const records = (header.batches?.records ?? []) as { meshArtifactId: string; vertexCount: number; indexCount: number; instanceCount: number }[];
  const shared = new Map(records.map(r => [r.meshArtifactId, r]));
  const meshBytes = (list: Iterable<{ vertexCount: number; indexCount: number }>) => [...list].reduce((sum, r) => sum + 4 * (r.vertexCount * 11 + r.indexCount), 0);
  const batchMeshes = records.length ? `; batch meshes ${mb(meshBytes(records))} in ${records.length} batches, ${mb(meshBytes(shared.values()))} in ${shared.size} distinct meshes, ${records.reduce((n, r) => n + r.instanceCount, 0)} instances` : "";
  return `header ${mb(size)} (batch records ${mb(JSON.stringify(header.batches).length)}, mesh records ${mb(JSON.stringify(header.meshRecords ?? header.meshRows ?? header.meshChanges).length)}), batch data ${mb(batches)}, other ${mb(bytes.length - 8 - size - batches)}${batchMeshes}`;
}

/** The editor's client: it applies every update of the run in turn, as the editor does, and never starts again. */
const updates = new SceneUpdates();
/** A second compiler builds the full packets compared against, so the first keeps its own base from edit to edit. It
 * runs in a second instance of the module, with its own linear memory, so the editor's compiler measures and fits
 * the memory it would have alone. */
const referenceModule = process.env.DRAFT_EDIT_VERIFY
  ? await import("../../generated/wasm/superspec_wasm.js?reference") as typeof import("../../generated/wasm/superspec_wasm.js")
  : undefined;
referenceModule?.initSync({ module: readFileSync(resolve(compilerRoot, "generated/wasm/superspec_wasm_bg.wasm")) });
const reference = referenceModule ? new referenceModule.Compiler() : undefined;
let chain = 0;

/** What a settling preview leaves at the base's until its settle update. */
const DEFERRED = new Set(["diagnostics", "reviews", "architecture"]);

/** The scene the client holds after this update, and after its settle update if any, must equal a standalone packet
 * of the same source: the preview in everything but its findings and context, the settled scene in everything. */
function verify(label: string, bytes: Uint8Array, settling: boolean, settle: Uint8Array | undefined, source: string, revision: number): void {
  const decoded = updates.decodePreview(bytes.slice().buffer);
  chain++;
  if (settling !== (decoded.chunks?.settling === true)) throw Error(`${label}: the preview's settling flag disagrees with the compiler.`);
  reference!.clear_assets();
  for (const [name, asset] of mounted) reference!.set_asset(name, asset);
  const full = new SceneUpdates().decodePreview(reference!.preview_compact_packet(source, revision, undefined).slice().buffer);
  const differs = (a: ScenePacket, b: ScenePacket, skip = new Set<string>()): string | undefined => {
    if (JSON.stringify(a.manifest.batches) !== JSON.stringify(b.manifest.batches)) return "batch records";
    if (JSON.stringify(a.manifest.meshes) !== JSON.stringify(b.manifest.meshes)) return "mesh records";
    // Everything else the editor reads from the manifest, field by field (a chunked update joins it from chunks and sections).
    const { meshes: _a, batches: _b, ...restA } = a.manifest, { meshes: _c, batches: _d, ...restB } = b.manifest;
    for (const name of new Set([...Object.keys(restA), ...Object.keys(restB)])) {
      if (skip.has(name)) continue;
      if (JSON.stringify((restA as Record<string, unknown>)[name]) !== JSON.stringify((restB as Record<string, unknown>)[name])) return `manifest ${name}`;
    }
    const draws = (packet: ScenePacket) => JSON.stringify([...packet.localDraws ?? []].sort(([x], [y]) => x < y ? -1 : x > y ? 1 : 0)
      .map(([id, draw]) => [id, draw.geometry.id, draw.geometry.positions.length, draw.geometry.indices.length, [...draw.transform]]));
    if (draws(a) !== draws(b)) return "local draws";
    const inputs = (packet: ScenePacket) => JSON.stringify([...packet.meshAttributes ?? []].map(([id, list]) => [id, list.map(input => [input.name, input.components, [...input.values]])]));
    if (inputs(a) !== inputs(b)) return "mesh inputs";
    for (const name of ["positions", "normals", "uvs", "colors", "indices", "placements", "values", "tints", "attributes"] as const) {
      const x = a.batches?.[name], y = b.batches?.[name];
      if (!x || !y) { if (x !== y) return name; continue; }
      if (x.length !== y.length || !Buffer.from(x.buffer, x.byteOffset, x.byteLength).equals(Buffer.from(y.buffer, y.byteOffset, y.byteLength))) return `batch ${name}`;
    }
    for (const name of ["positions", "normals", "uvs", "colors", "indices"] as const) {
      const x = a[name], y = b[name];
      if (!Buffer.from(x.buffer, x.byteOffset, x.byteLength).equals(Buffer.from(y.buffer, y.byteOffset, y.byteLength))) return `scene ${name}`;
    }
    return undefined;
  };
  const difference = differs(decoded, full, settling ? DEFERRED : undefined);
  if (difference) throw Error(`${label}: after ${chain} updates the client's scene differs from a full packet in its ${difference}.`);
  if (settle) {
    const settled = updates.decodePreview(settle.slice().buffer);
    if (settled.chunks?.settling || settled.manifest.revision !== revision) throw Error(`${label}: the settle update is not the preview's.`);
    if (settled.chunks?.list.some((chunk, index) => chunk !== decoded.chunks?.list[index])) throw Error(`${label}: the settle update replaced chunks.`);
    const after = differs(settled, full);
    if (after) throw Error(`${label}: after ${chain} updates and a settle the client's scene differs from a full packet in its ${after}.`);
  }
  console.log(`  verified against a full packet after ${chain} updates in one chain${settle ? ", the preview without and the settled scene with its findings and context" : ""}`);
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
