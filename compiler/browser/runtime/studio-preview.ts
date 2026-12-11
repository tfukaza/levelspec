export type StudioPreviewMode = "automatic" | "draft" | "finished";
export type StudioPreviewStage = "draft" | "finished" | "refinement";

/** Schedules revisions independently of the renderer and the native or Wasm compiler host. */
export class StudioPreview {
  private active?: {
    revision: number;
    mode: StudioPreviewMode;
    stage: StudioPreviewStage;
    compile: (draftMaterials: boolean, packetRevision: number) => void;
  };
  private timer?: ReturnType<typeof setTimeout>;
  private readonly settleMs: number;

  constructor(settleMs = 200) { this.settleMs = settleMs; }

  /** Starts the revision's compile at once: the compiler cancels the one it supersedes. */
  request(revision: number, mode: StudioPreviewMode, compile: (draftMaterials: boolean, packetRevision: number) => void): void {
    this.cancel();
    const stage = mode === "finished" ? "finished" : "draft";
    this.active = { revision, mode, stage, compile };
    compile(stage === "draft", revision * 2);
  }

  /** Two material passes of the same document can have different retained buffers. */
  stage(packetRevision: number): StudioPreviewStage | undefined {
    const active = this.active;
    if (active && packetRevision === active.revision * 2 + Number(active.stage === "refinement")) return active.stage;
  }

  /** Refinement starts only after the current draft has been admitted and displayed. */
  displayed(revision: number): boolean {
    const active = this.active;
    if (!active || active.revision !== revision || active.mode !== "automatic" || active.stage !== "draft") return false;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      if (this.active !== active) return;
      active.stage = "refinement";
      active.compile(false, revision * 2 + 1);
    }, this.settleMs);
    return true;
  }

  cancel(): void {
    clearTimeout(this.timer);
    this.active = undefined;
  }
}
