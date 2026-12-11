const PROBE_MS = 100;

/** Reads a revocable URL so a synchronous Wasm call can observe a newer edit. */
export class CancellationProbe {
  private token?: string;
  private cancelled = false;
  private lastProbe = -Infinity;
  private supported?: boolean;

  /** Starts a request and reports whether cooperative cancellation is available. */
  start(token?: string): boolean {
    this.cancelled = false;
    this.lastProbe = -Infinity;
    this.token = token && this.canProbe() ? token : undefined;
    return this.token !== undefined;
  }

  /** Polls at a bounded rate inside Wasm. */
  stopped(): boolean {
    if (this.cancelled || !this.token) return this.cancelled;
    const now = performance.now();
    if (now - this.lastProbe < PROBE_MS) return false;
    this.lastProbe = now;
    this.cancelled = !this.loads(this.token);
    return this.cancelled;
  }

  /** Checks the worker can distinguish the two states of a cancellation URL. */
  private canProbe(): boolean {
    if (this.supported !== undefined) return this.supported;
    const token = URL.createObjectURL(new Blob(["1"]));
    const live = this.loads(token);
    URL.revokeObjectURL(token);
    return this.supported = live && !this.loads(token);
  }

  /** Returns whether the creating page still owns the URL. */
  private loads(url: string): boolean {
    try {
      const request = new XMLHttpRequest();
      request.open("GET", url, false);
      request.send();
      return request.status === 200;
    } catch { return false; }
  }
}
