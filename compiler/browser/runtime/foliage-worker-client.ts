/** The editable viewer can replace a slow request without holding the render thread. */
export class FoliageWorker<Request> {
  constructor(private readonly create: () => Worker) {}
  private worker?: Worker;
  private pending?: (reason: Error) => void;

  prepare(input: Request, signal: AbortSignal): Promise<ArrayBuffer> {
    signal.throwIfAborted();
    if (this.pending) this.close();
    const worker = this.worker ??= this.create();
    return new Promise((resolve, reject) => {
      const dispose = () => {
        signal.removeEventListener("abort", abort);
        worker.onmessage = worker.onerror = worker.onmessageerror = null;
        this.pending = undefined;
      };
      const abort = () => this.close();
      this.pending = reason => { dispose(); reject(reason); };
      signal.addEventListener("abort", abort, { once: true });
      worker.onmessage = ({ data }: MessageEvent<{ bytes?: ArrayBuffer; error?: string }>) => {
        dispose();
        if (data.bytes) resolve(data.bytes);
        else reject(Error(data.error || "The foliage worker returned no draw packet."));
      };
      worker.onerror = event => this.close(Error(event.message || "The foliage worker failed."));
      worker.onmessageerror = () => this.close(Error("The foliage worker returned an unreadable message."));
      try { worker.postMessage(input); }
      catch (error) { this.close(error instanceof Error ? error : Error(String(error))); }
    });
  }

  close(reason: Error = new DOMException("Foliage preparation superseded.", "AbortError")): void {
    this.worker?.terminate();
    this.worker = undefined;
    this.pending?.(reason);
  }
}
