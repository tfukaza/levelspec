import type { ValidationReport } from "../model/validation.ts";
import type { ExportProgress } from "./authoring.ts";
export interface Compilation {
  revision: number;
  buffer?: ArrayBuffer;
  packetLayout?: "rust";
  compileMs?: number;
  workers?: number;
  error?: string;
  validation?: ValidationReport;
}

export type CompileFormat = "scene" | "glb" | "glb-png" | "asset-pack" | "validate";

interface Job {
  source: string;
  revision: number;
  assets: Record<string, Uint8Array>;
  format: CompileFormat;
  baseRevision?: number;
  draftMaterials: boolean;
  retry?: boolean;
}

/** Keeps the preview worker warm through ordinary edits and starts only the newest queued job. */
export class BrowserCompiler {
  private worker?: Worker;
  private running?: { job: Job; token?: string; cancelled: boolean };
  private waiting?: Job;
  private watchdog?: ReturnType<typeof setTimeout>;
  private disposed = false;

  constructor(private readonly receive: (result: Compilation) => void,
    private readonly progress?: (revision: number, progress: ExportProgress) => void) {}

  /** Supersedes the previous request and coalesces input while it stops. */
  compile(source: string, revision: number, assets: Record<string, Uint8Array> = {}, format: CompileFormat = "scene", baseRevision?: number, draftMaterials = false): void {
    if (this.disposed) return;
    const job = { source, revision, assets: { ...assets }, format, baseRevision, draftMaterials };
    this.cancelPending();
    if (this.running) this.waiting = job;
    else this.start(job);
  }

  /** Starts a job on an idle worker or creates a replacement after a failure. */
  private start(job: Job): void {
    if (!this.worker) {
      let worker: Worker;
      try {
        worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
      } catch (error) {
        this.receive({ revision: job.revision, error: String(error) });
        return;
      }
      this.worker = worker;
      worker.onmessage = (event: MessageEvent<Compilation | { revision: number; progress: ExportProgress }>) => {
        const running = this.running;
        if (this.worker !== worker || running?.job.revision !== event.data.revision) return;
        if ("progress" in event.data) {
          if (!running.cancelled) this.progress?.(event.data.revision, event.data.progress);
          return;
        }
        this.settle();
        const next = this.waiting;
        this.waiting = undefined;
        if (event.data.error && !running.cancelled) this.reset();
        if (next) this.start(next);
        if (!running.cancelled) this.receive(event.data);
      };
      const failed = (message: string) => {
        const running = this.running;
        if (this.worker !== worker || !running) return;
        const next = this.waiting;
        this.reset();
        if (next) this.start(next);
        else if (!running.cancelled && !running.job.retry && running.job.format === "scene") {
          this.start({ ...running.job, baseRevision: undefined, retry: true });
        } else if (!running.cancelled) this.receive({ revision: running.job.revision, error: message });
      };
      worker.onerror = event => failed(event.message || "Compiler worker failed.");
      worker.onmessageerror = () => failed("Could not read the compiler worker response.");
    }
    const token = job.format === "scene" ? URL.createObjectURL(new Blob(["1"])) : undefined;
    this.running = { job, token, cancelled: false };
    try {
      this.worker.postMessage({ ...job, cancelToken: token, compactPreview: job.format === "scene" && job.draftMaterials,
        format: job.format === "scene" ? "update" : job.format });
    } catch (error) {
      this.reset();
      this.receive({ revision: job.revision, error: String(error) });
    }
  }

  /** Clears request-specific resources while leaving the idle worker available. */
  private settle(): void {
    if (this.running?.token) URL.revokeObjectURL(this.running.token);
    clearTimeout(this.watchdog);
    this.watchdog = undefined;
    this.running = undefined;
  }

  /** Releases the worker and its Wasm memory. */
  reset(): void {
    this.worker?.terminate();
    this.worker = undefined;
    this.waiting = undefined;
    this.settle();
  }

  /** Cancels the consumer now and gives the engine time to stop before replacing it. */
  cancelPending(): void {
    this.waiting = undefined;
    if (!this.running || this.running.cancelled) return;
    if (!this.running.token) { this.reset(); return; }
    this.running.cancelled = true;
    URL.revokeObjectURL(this.running.token);
    this.watchdog = setTimeout(() => {
      const next = this.waiting;
      this.reset();
      if (next) this.start(next);
    }, 1500);
  }

  dispose(): void { this.reset(); this.disposed = true; }
}
