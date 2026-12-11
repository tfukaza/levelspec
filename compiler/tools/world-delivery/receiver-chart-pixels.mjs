import { runMaterials } from "../delivery/materials-cli.mjs";
import { nativeDeliveryLane } from "../delivery/native-delivery-lane.mjs";
import { filterChart } from "./chart-atlas.mjs";

export const receiverChartCommand = "paint-receiver-charts";

export async function receiverChartLimits(cli) {
  const output = await runMaterials(cli, ["delivery-texture-profiles"]);
  const { receiverCharts: limits } = JSON.parse(output);
  if (![limits?.pixels, limits?.samples, limits?.edge, limits?.padding, limits?.count]
    .every(value => Number.isSafeInteger(value) && value > 0)) throw Error("Native receiver chart painter returned invalid limits.");
  return limits;
}

/** Paint resized charts in one persistent worker. Copy equal-size rows on the publisher side. */
export function receiverChartPainter(cli, limits, pad) {
  let lane;
  return {
    async paint(tile, jobs, targets, pages, role, label) {
      const { width, height, data } = tile;
      if (![width, height].every(value => Number.isSafeInteger(value) && value > 0) || data.length !== width * height * 4)
        throw Error(`Invalid receiver pixels for ${label}.`);
      const admitted = width <= limits.edge && height <= limits.edge && width * height <= limits.pixels && pad <= limits.padding;
      let batch = [], pixels = 0, samples = 0;
      async function flush() {
        if (!batch.length) return;
        const request = Buffer.alloc(4 + batch.length * 28);
        request.writeUInt32LE(batch.length);
        let offset = 4;
        for (const { source, w, h } of batch) {
          for (const value of [source.x, source.y, source.w, source.h, source.gutter, w, h]) {
            request.writeUInt32LE(value, offset);
            offset += 4;
          }
        }
        lane ??= nativeDeliveryLane(cli, receiverChartCommand, "receiver atlas");
        const { payload } = await lane.exchange({ size: [width, height], padding: pad, role }, [request, data], pixels * 4)
          .catch(cause => { throw Error(`Could not paint receiver charts for ${label}: ${cause.message}`, { cause }); });
        if (payload.length !== pixels * 4) throw Error(`Incomplete native chart pixels for ${label}.`);
        offset = 0;
        for (const { page, x, y, w, h } of batch) {
          const stride = (w + 2 * pad) * 4, targetWidth = pages[page].width;
          for (let row = 0; row < h + 2 * pad; row++, offset += stride) {
            const at = ((y - pad + row) * targetWidth + x - pad) * 4;
            targets[page].set(payload.subarray(offset, offset + stride), at);
          }
        }
        batch = []; pixels = 0; samples = 0;
      }
      for (const job of jobs) {
        const { source, page, x, y, w, h } = job;
        const innerWidth = source.w - 2 * source.gutter, innerHeight = source.h - 2 * source.gutter;
        const rectangle = [source.x, source.y, source.w, source.h, source.gutter, w, h]
          .every(value => Number.isSafeInteger(value) && value >= 0)
          && innerWidth > 0 && innerHeight > 0 && w > 0 && h > 0 && source.x + source.w <= width && source.y + source.h <= height;
        if (!rectangle) throw Error(`Invalid receiver chart rectangle for ${label}.`);
        const paddedWidth = w + 2 * pad, paddedHeight = h + 2 * pad;
        const pageWidth = pages[page]?.width, target = targets[page];
        if (!Number.isSafeInteger(x) || !Number.isSafeInteger(y) || !Number.isSafeInteger(pageWidth) || !target || x < pad || y < pad
          || x + w + pad > pageWidth || (y + h + pad) * pageWidth * 4 > target.length)
          throw Error(`Invalid receiver chart placement for ${label}.`);
        const area = paddedWidth * paddedHeight;
        const work = (Math.ceil(innerWidth / w) + 1) * (Math.ceil(innerHeight / h) + 1) * area;
        if (!admitted || innerWidth === w && innerHeight === h || paddedWidth > limits.edge || paddedHeight > limits.edge
          || area > limits.pixels || work > limits.samples) {
          filterChart(data, width, source, target, pageWidth, { x, y, w, h, pad }, role);
          continue;
        }
        if (batch.length === limits.count || pixels + area > limits.pixels || samples + work > limits.samples) await flush();
        batch.push(job);
        pixels += area;
        samples += work;
      }
      await flush();
    },
    async close(abort) { await lane?.close(abort); },
  };
}
