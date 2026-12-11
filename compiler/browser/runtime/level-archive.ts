import type { ArchiveRequest } from "./level-archive-worker.ts";
import { runWorker } from "./run-worker.ts";

/** Transfer compiler output for packing while retaining the editor's original companion bytes. */
export function assembleArchive(request: ArchiveRequest, signal: AbortSignal): Promise<{ name: string; blob: Blob }> {
  const worker = new Worker(new URL("./level-archive-worker.ts", import.meta.url), { type: "module" });
  return runWorker(worker, request, signal, [request.input]);
}
