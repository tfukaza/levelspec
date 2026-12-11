import { packCompiledLevel } from "../../../tools/asset-pack/level.mjs";

export type ArchiveRequest = {
  input: ArrayBuffer;
  companions: Record<string, Uint8Array>;
  format: "sspack" | "ssproject";
};
export type ArchiveResult = { name: string; blob: Blob } | { error: string };

/** Assemble mesh and material assets off the editor thread. The caller owns the worker lifetime. */
self.onmessage = async ({ data }: MessageEvent<ArchiveRequest>) => {
  try {
    const pack = await packCompiledLevel(data.input, data.companions, data.format);
    self.postMessage({ name: pack.id + "." + data.format, blob: pack.blob } satisfies ArchiveResult);
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) } satisfies ArchiveResult);
  }
};
