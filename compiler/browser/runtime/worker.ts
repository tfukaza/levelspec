import initialize, { Compiler, prepareTextures } from "../../generated/wasm/superspec_wasm.js";
import wasmUrl from "../../generated/wasm/superspec_wasm_bg.wasm?url";
import { mountLibraryAssets } from "./library.ts";
import { encodeTextures, type TextureJob } from "./texture-encoder.ts";

let ready: Promise<void> | undefined;
type PacketCompiler = Compiler & {
  packet_layout_version(): number;
  export_asset_inputs(source: string): Uint8Array;
  preview_draft_packet: Compiler["preview_packet"];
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
type Request = { source: string; revision: number; baseRevision?: number; assets?: Record<string, Uint8Array>; format?: "scene" | "update" | "glb" | "glb-png" | "asset-pack" | "validate"; draftMaterials?: boolean };
let turn = Promise.resolve();
self.onmessage = (event: MessageEvent<Request>) => {
  turn = turn.then(() => compile(event.data));
};

async function compile(request: Request): Promise<void> {
  const { source, revision, assets, format } = request;
  try {
    await (ready ??= initializeRuntime());
    const start = performance.now();
    // Each request owns a complete asset snapshot; replacements never count old and new entries together.
    compiler ??= new CompilerType() as PacketCompiler;
    if (compiler.packet_layout_version() !== 1) throw Error("Expected a version 1 SuperSpec Wasm compiler.");
    compiler.clear_assets();
    // GLBs may carry KTX2 textures, which admission validates with the texture codec module.
    if (Object.keys(assets ?? {}).some(name => /\.(glb|gltf|ktx2)$/i.test(name))) await prepare();
    for (const [name, bytes] of Object.entries(assets ?? {})) compiler.set_asset(name, bytes);
    if (format === "validate") {
      self.postMessage({ revision, validation: JSON.parse(compiler.validate(source, revision)), compileMs: performance.now() - start, workers });
      return;
    }
    const active = compiler;
    await mountLibraryAssets(
      () => active.library_assets(source, true),
      (name, bytes) => active.set_asset(name, bytes),
      prepare, [], !request.draftMaterials);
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
    } else if (update) {
      const preview = request.draftMaterials ? compiler.preview_draft_packet : compiler.preview_packet;
      bytes = preview.call(compiler, source, revision, request.baseRevision, true, true);
    } else {
      bytes = glb ? compiler.export_glb(source, false, false) : compiler.compile(source, revision);
    }
    const compileMs = performance.now() - start;
    // wasm-bindgen returns an owned copy, not a view of mutable Wasm linear memory.
    const packetLayout = glb || format === "asset-pack" ? undefined : "rust";
    self.postMessage({ revision, buffer: bytes.buffer, packetLayout,
      compileMs, workers, cacheStats: JSON.parse(compiler.cache_stats()) }, { transfer: [bytes.buffer] });
  } catch (error) {
    self.postMessage({ revision, error: error instanceof Error ? error.message : String(error) });
  } finally {
    compiler?.clear_assets();
  }
}
