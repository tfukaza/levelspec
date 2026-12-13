import initialize, { Compiler, prepareTextures } from "../../generated/wasm/superspec_wasm.js";
import wasmUrl from "../../generated/wasm/superspec_wasm_bg.wasm?url";
import { mountLibraryAssets } from "./library.ts";
import { encodeTextures, type TextureJob } from "./texture-encoder.ts";
import { CancellationProbe } from "./cancellation-probe.ts";
import { sha256Hex } from "./content-hash.ts";

let ready: Promise<void> | undefined;
type PacketCompiler = Compiler & {
  packet_layout_version(): number;
  export_asset_inputs(source: string): Uint8Array;
  preview_draft_packet: Compiler["preview_packet"];
  set_cancellable(enabled: boolean): void;
  same_library_inputs(before: string, after: string): boolean;
  draft_library_assets(source: string): string;
  preview_compact_packet(source: string, revision: number, baseRevision?: number): Uint8Array;
  set_deferred(deferred: boolean): void;
  preview_settling(): boolean;
  preview_settle_packet(): Uint8Array | undefined;
};
let compiler: PacketCompiler | undefined;
let CompilerType = Compiler;
let prepare = prepareTextures;
let workers = 1;
interface ThreadedModule {
  default: typeof initialize;
  Compiler: typeof Compiler;
  prepareTextures: typeof prepareTextures;
  initThreadPool: (workers: number) => Promise<void>;
}
const threadedModules = import.meta.glob<ThreadedModule>("../../generated/wasm-threaded/superspec_wasm.js");
const threadedBinaries = import.meta.glob<string>("../../generated/wasm-threaded/superspec_wasm_bg.wasm", { query: "?url", import: "default", eager: true });

/** Selects a shared-memory build only on an isolated page with an available threaded artifact. */
async function initializeRuntime(): Promise<void> {
  const load = Object.values(threadedModules)[0];
  const binary = Object.values(threadedBinaries)[0];
  if (crossOriginIsolated && typeof SharedArrayBuffer !== "undefined" && load && binary) {
    const module = await load();
    await module.default({ module_or_path: binary });
    workers = Math.max(1, Math.min(4, navigator.hardwareConcurrency || 1));
    await module.initThreadPool(workers);
    CompilerType = module.Compiler;
    prepare = module.prepareTextures;
    return;
  }
  await initialize({ module_or_path: wasmUrl });
}
type Request = { source: string; revision: number; baseRevision?: number; assets?: Record<string, Uint8Array>; format?: "scene" | "update" | "glb" | "glb-png" | "asset-pack" | "validate"; draftMaterials?: boolean; cancelToken?: string; compactPreview?: boolean };
const cancellation = new CancellationProbe();
(globalThis as typeof globalThis & { superspecCancelled: () => boolean }).superspecCancelled = () => cancellation.stopped();
let draftLibrary: { source: string; snapshot: string; passes: string[] } | undefined;
let turn = Promise.resolve();
self.onmessage = (event: MessageEvent<Request>) => {
  turn = turn.then(() => compile(event.data));
};

/** Identifies an immutable request snapshot, including same-length byte replacements. */
async function assetSnapshot(assets: Record<string, Uint8Array>): Promise<string> {
  return JSON.stringify(await Promise.all(Object.keys(assets).sort()
    .map(async name => [name, await sha256Hex(assets[name])])));
}

/** Mounts the shipped companions, replaying completed discovery for equivalent Draft inputs. */
async function mountForRequest(active: PacketCompiler, request: Request): Promise<void> {
  const supplied = Object.keys(request.assets ?? {});
  const reuse = request.format === "update" && request.draftMaterials;
  const snapshot = reuse ? await assetSnapshot(request.assets ?? {}) : undefined;
  const cached = snapshot !== undefined && draftLibrary?.snapshot === snapshot
    && active.same_library_inputs(draftLibrary.source, request.source) ? draftLibrary : undefined;
  const passes: string[] = [];
  await mountLibraryAssets(() => {
    if (cancellation.stopped()) throw Error("Preview cancelled.");
    const result = cached?.passes[passes.length] ?? (request.draftMaterials
      ? active.draft_library_assets(request.source) : active.library_assets(request.source, true));
    passes.push(result);
    return result;
  }, (name, bytes) => active.set_asset(name, bytes), prepare, request.format === "update" ? supplied : [], !request.draftMaterials);
  if (!cancellation.stopped() && snapshot !== undefined) draftLibrary = { source: request.source, snapshot, passes };
}

/** Runs the findings and context of a posted preview and posts its settle update. Every exit posts a settle result, which
 * ends the job; a newer edit cancels the settle and its update is settled instead. */
function settle(active: PacketCompiler, revision: number): void {
  const start = performance.now();
  try {
    if (cancellation.stopped()) { self.postMessage({ revision, settle: true }); return; }
    const bytes = active.preview_settle_packet();
    // A settling update always has a settle; none is a failure the editor must show.
    if (!bytes) self.postMessage({ revision, settle: true, error: "The findings of this revision could not be settled." });
    else self.postMessage({ revision, settle: true, buffer: bytes.buffer, packetLayout: "rust", compileMs: performance.now() - start },
      { transfer: [bytes.buffer] });
  } catch (error) {
    self.postMessage({ revision, settle: true, error: error instanceof Error ? error.message : String(error) });
  }
}

/** Runs one request and frees its asset snapshot on every exit. */
async function compile(request: Request): Promise<void> {
  const { source, revision, assets, format } = request;
  try {
    await (ready ??= initializeRuntime());
    const start = performance.now();
    // Each request owns a complete asset snapshot; replacements never count old and new entries together.
    compiler ??= new CompilerType() as PacketCompiler;
    if (compiler.packet_layout_version() !== 1) throw Error("Expected a version 1 SuperSpec Wasm compiler.");
    const cancellable = cancellation.start(request.cancelToken);
    compiler.set_cancellable(cancellable);
    // Compact Draft previews arrive before their findings and context, which follow as a settle update. Only a settle
    // a newer edit can stop is worth deferring: otherwise the edit would wait for it and the compiler's watchdog.
    compiler.set_deferred?.(cancellable);
    if (cancellation.stopped()) throw Error("Preview cancelled.");
    compiler.clear_assets();
    // GLBs may carry KTX2 textures, which admission validates with the texture codec module.
    if (Object.keys(assets ?? {}).some(name => /\.(glb|gltf|ktx2)$/i.test(name))) await prepare();
    for (const [name, bytes] of Object.entries(assets ?? {})) compiler.set_asset(name, bytes);
    if (format === "validate") {
      self.postMessage({ revision, validation: JSON.parse(compiler.validate(source, revision)), compileMs: performance.now() - start, workers });
      return;
    }
    await mountForRequest(compiler, request);
    if (cancellation.stopped()) throw Error("Preview cancelled.");
    const update = format === "update";
    const glb = format === "glb" || format === "glb-png";
    let bytes: Uint8Array;
    if (format === "asset-pack") {
      bytes = compiler.export_asset_inputs(source);
    } else if (format === "glb") {
      const staged = compiler;
      const jobs = JSON.parse(staged.stage_glb(source)) as TextureJob[];
      const textures = await encodeTextures(jobs, index => staged.staged_texture(index),
        (done, total) => self.postMessage({ revision, progress: { encoded: done, textures: total } }));
      bytes = staged.finish_glb(textures.encoded, textures.lengths);
    } else if (update && request.draftMaterials && request.compactPreview) {
      bytes = compiler.preview_compact_packet(source, revision, request.baseRevision);
    } else if (update) {
      const preview = request.draftMaterials ? compiler.preview_draft_packet : compiler.preview_packet;
      bytes = preview.call(compiler, source, revision, request.baseRevision, true, true);
    } else {
      bytes = glb ? compiler.export_glb(source, false, false) : compiler.compile(source, revision);
    }
    const compileMs = performance.now() - start;
    // wasm-bindgen returns an owned copy, not a view of mutable Wasm linear memory.
    const packetLayout = glb || format === "asset-pack" ? undefined : "rust";
    const settling = update && !!request.compactPreview && compiler.preview_settling?.() === true;
    self.postMessage({ revision, buffer: bytes.buffer, packetLayout, settling,
      compileMs, workers, cacheStats: JSON.parse(compiler.cache_stats()) }, { transfer: [bytes.buffer] });
    if (settling) settle(compiler, revision);
  } catch (error) {
    self.postMessage({ revision, error: error instanceof Error ? error.message : String(error) });
  } finally {
    cancellation.start();
    compiler?.clear_assets();
  }
}
