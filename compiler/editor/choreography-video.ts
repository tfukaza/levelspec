import { manualWebGpuFrames, type FrameProfileTarget } from "#render-engine";

type EncodedFrame = { data: string; key: boolean; config?: number[] };
export type ChoreographyEncoder = { draw(index: number, key: boolean): Promise<void>; finish(): Promise<void>; close(): void };

export async function encodeChoreography(target: FrameProfileTarget, fps: number, receive: (frame: EncodedFrame) => Promise<void>): Promise<ChoreographyEncoder> {
  const canvas = target.renderer.domElement;
  const draw = () => target.render();
  // Offline encoding can draw several poses in one animation tick. FRAME-scoped passes need a tick per VideoFrame.
  const render = target.backend === "webgpu" ? manualWebGpuFrames(target.renderer, draw) : draw;
  const { width, height } = canvas;
  const config = {
    codec: width * height > 1920 * 1080 || fps > 30 ? "avc1.640034" : "avc1.640028",
    width, height, bitrate: 12_000_000, framerate: fps, avc: { format: "avc" as const }, latencyMode: "realtime" as const,
  };
  if (!globalThis.VideoEncoder || !(await VideoEncoder.isConfigSupported(config)).supported)
    throw Error("This browser cannot encode H.264 at the requested size and frame rate.");
  const pending = new Set<Promise<void>>();
  let failure: unknown;
  const encoder = new VideoEncoder({
    error: error => { failure ??= error; },
    output(chunk, metadata) {
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      let binary = "";
      for (let offset = 0; offset < data.length; offset += 8192)
        binary += String.fromCharCode(...data.subarray(offset, offset + 8192));
      const description = metadata?.decoderConfig?.description;
      const send = receive({
        data: btoa(binary), key: chunk.type === "key",
        ...(description && { config: Array.from(new Uint8Array(ArrayBuffer.isView(description)
          ? description.buffer.slice(description.byteOffset, description.byteOffset + description.byteLength) : description)) }),
      }).catch(error => { failure ??= error; }).finally(() => pending.delete(send));
      pending.add(send);
    },
  });
  encoder.configure(config);
  const flush = async () => {
    if (failure) throw failure;
    await encoder.flush();
    await Promise.all(pending);
    if (failure) throw failure;
  };
  return {
    async draw(index, key) {
      if (failure) throw failure;
      const timestamp = Math.round(index * 1_000_000 / fps);
      const duration = Math.round((index + 1) * 1_000_000 / fps) - timestamp;
      render();
      const frame = new VideoFrame(canvas, { timestamp, duration });
      try {
        if (encoder.encodeQueueSize >= 6 || pending.size >= 12) await flush();
        encoder.encode(frame, { keyFrame: key });
      }
      finally { frame.close(); }
    },
    finish: flush,
    close() { if (encoder.state !== "closed") encoder.close(); },
  };
}
