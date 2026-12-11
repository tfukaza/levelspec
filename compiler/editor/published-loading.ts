export type PublishedViewerProgress = {
  onProgress(completed: number, total: number): void;
  onPreparing(uploadedTextures?: number): void;
  onFirstFrame(): void;
};

function createNativeLoading() {
  const status = document.querySelector<HTMLOutputElement>("#status")!;
  const panel = document.querySelector<HTMLElement>("#published-loading")!;
  const message = panel.querySelector("p")!;
  const progress = panel.querySelector("progress")!;
  const retry = panel.querySelector("button")!;
  let request = 0;

  function show(stage: string, text: string, cover: boolean) {
    status.dataset.stage = stage;
    if (status.textContent !== text) status.textContent = text;
    if (message.textContent !== text) message.textContent = text;
    status.toggleAttribute("data-published-overlay", cover);
    panel.hidden = !cover;
  }

  function start(stage: string, text: string, cover = true) {
    request++;
    status.dataset.state = "loading";
    delete status.dataset.renderer;
    progress.hidden = false;
    retry.hidden = true;
    show(stage, text, cover);
  }

  function finish(text: string) {
    request++;
    status.dataset.state = "ready";
    show("ready", text, false);
  }

  retry.onclick = () => location.reload();

  return {
    start,
    finish,
    open(backend: "WebGL" | "WebGPU", reason?: string): PublishedViewerProgress {
      start("renderer", reason ? "Opening " + backend + " · " + reason : "Opening " + backend + "…");
      const loading = request;
      return {
        onProgress(completed) {
          if (request !== loading) return;
          const detail = completed ? " · " + completed + " completed" : "";
          show("resources", "Loading scene resources" + detail + "…", true);
        },
        onPreparing(uploadedTextures) {
          if (request !== loading) return;
          const detail = uploadedTextures ? " · " + uploadedTextures + " visible textures uploaded" : "";
          show("first-frame", "Preparing the first view" + detail + "…", true);
        },
        onFirstFrame() {
          if (request === loading) show("visible", "Scene visible · " + backend, false);
        },
      };
    },
    ready(backend: "webgpu" | "webgl", text: string) {
      status.dataset.renderer = backend;
      status.dataset.appearance = "standard";
      finish(text);
    },
    fail(error: unknown, cover = true) {
      request++;
      delete status.dataset.renderer;
      status.dataset.state = "error";
      progress.hidden = true;
      retry.hidden = false;
      show("error", cover ? String(error) : "Scene load failed.", cover);
    },
  };
}

export const nativeLoading = createNativeLoading();
export type PublishedLoading = typeof nativeLoading;
