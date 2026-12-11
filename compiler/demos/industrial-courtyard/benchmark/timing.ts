import { frameCompletionQueue, frameQueueDepth, measureGpuFrame } from "#render-frame-timing";
import type { PublishedScene } from "@superspec/render";

export { frameCompletionQueue as completionQueue, frameQueueDepth as queueDepth };

export interface GpuTimingSample {
  routeProgress: number;
  gpuMs: number | null;
}

export async function measureGpu(world: PublishedScene, count: number, pose: (progress: number) => void,
  draw: () => void, signal: AbortSignal) {
  const samples: GpuTimingSample[] = [];
  if (!count) return { method: "disabled", samples };
  for (let index = 0; index < count; index++) {
    signal.throwIfAborted();
    const routeProgress = (index + .5) / count;
    pose(routeProgress);
    world.renderer.info.reset();
    const gpuMs = await measureGpuFrame(world, draw, signal);
    if (gpuMs === undefined) return { method: "unavailable", samples: [] };
    samples.push({ routeProgress, gpuMs });
  }
  return { method: world.backend === "webgl" ? "webgl-time-elapsed" : "webgpu-pass-timestamps", samples };
}
