/** Run a single browser authoring job and release the worker on completion, failure or cancellation. */
export async function runWorker<T>(worker: Worker, message: unknown, signal: AbortSignal, transfer: Transferable[] = []): Promise<T> {
  let abort: (() => void) | undefined;
  try {
    signal.throwIfAborted();
    return await new Promise((resolve, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
      worker.onmessage = ({ data }: MessageEvent<T & {error?: string}>) => {
        if (data.error !== undefined) reject(Error(data.error));
        else resolve(data);
      };
      worker.onerror = event => reject(Error(event.message || "Authoring worker failed."));
      worker.onmessageerror = () => reject(Error("Could not receive the authoring result."));
      worker.postMessage(message, transfer);
    });
  } finally {
    if (abort) signal.removeEventListener("abort", abort);
    worker.terminate();
  }
}
