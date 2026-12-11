import wasmUrl from "../../generated/wasm/superspec_wasm_bg.wasm?url";
import type { FoliageRequest } from "./foliage-compiler.ts";
import { prepareGrass } from "../../plugins/treespec/grass.ts";

const loadWasm = () => import("../../generated/wasm/superspec_wasm.js").then(async wasm => {
  await wasm.default({ module_or_path: wasmUrl });
  return wasm;
});
let ready: ReturnType<typeof loadWasm> | undefined;
const encode = new TextEncoder();
self.onmessage = async ({ data }: MessageEvent<FoliageRequest>) => {
  try {
    if (data.kind === "grass") {
      const bytes = prepareGrass(data.input);
      self.postMessage({ bytes }, { transfer: [bytes] });
      return;
    }
    const wasm = await (ready ??= loadWasm());
    const prepare = Reflect.get(wasm, `prepare_${data.kind.replace("-", "_")}`) as ((input: Uint8Array) => Uint8Array<ArrayBuffer>) | undefined;
    if (!prepare) throw Error(`The installed compiler does not provide prepared ${data.kind} draws.`);
    const bytes = prepare(encode.encode(JSON.stringify(data.input)));
    self.postMessage({ bytes: bytes.buffer }, { transfer: [bytes.buffer] });
  } catch (error) { self.postMessage({ error: String(error) }); }
};
