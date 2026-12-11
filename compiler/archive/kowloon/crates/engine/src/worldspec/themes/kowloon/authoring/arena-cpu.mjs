import { createHash } from "node:crypto";
import { bakeIdentity, projectArchive, studio } from "../../../../../../../tools/headless/host.mjs";
import { nativeDeliveryLane } from "../../../../../../../tools/delivery/native-delivery-lane.mjs";

function chartRequest(chart, signedArris) {
  const { features: rows, ...domain } = chart.domain;
  const features = [], namedFeatures = [];
  for (let i = 0; i < rows.length; i += 12) {
    const start = rows.slice(i, i + 3), end = rows.slice(i + 4, i + 7);
    const kind = rows[i + 3];
    if (kind === 5) {
      namedFeatures.push({ name: "hanger", points: [start, end] });
    } else {
      if (kind !== 0 && kind !== 1) throw Error("Invalid Arena chart feature " + kind);
      features.push({
        start, end, kind: kind ? "concave" : "convex", angle: rows[i + 7],
        ...(rows[i + 11] ? { normal: rows.slice(i + 8, i + 11) } : {}),
      });
    }
  }
  return { material: chart.group, domain, features, namedFeatures, signedArris };
}

/** Cache identity remains cheap on warm runs. The first chart opens the native project. */
export async function prepareArenaCpu(project, { workers = 4 } = {}) {
  const archive = await projectArchive(project);
  const identity = createHash("sha256").update(await bakeIdentity()).update(archive).digest("hex");
  let lane, limits, failed = false;
  return {
    identity,
    async *bake(charts, signedArris) {
      let first = 0;
      try {
        if (!lane) {
          lane = nativeDeliveryLane(studio, "planar-material-lane", "planar materials");
          const { response } = await lane.exchange({ action: "open", bytes: archive.length, workers }, [archive], 0);
          if (!Number.isSafeInteger(response.jobCount) || response.jobCount < 1 ||
              !Number.isSafeInteger(response.mapBytes) || response.mapBytes < 1)
            throw Error("Invalid native planar material limits.");
          limits = response;
        }
        while (first < charts.length) {
          const wave = [];
          let bytes = 0;
          while (first + wave.length < charts.length && wave.length < limits.jobCount) {
            const chart = charts[first + wave.length];
            const chartBytes = chart.w * chart.h * 12;
            if (bytes + chartBytes > limits.mapBytes) break;
            wave.push(chart);
            bytes += chartBytes;
          }
          if (!wave.length) throw Error("Arena chart exceeds the native planar material map allowance.");
          const body = Buffer.from(JSON.stringify(wave.map(chart => chartRequest(chart, signedArris))));
          const { response, payload } = await lane.exchange({ action: "bake", bytes: body.length }, [body], bytes);
          if (payload.length !== bytes || response.sizes?.length !== wave.length ||
              wave.some(({ w, h }, i) => response.sizes[i]?.[0] !== w || response.sizes[i]?.[1] !== h))
            throw Error("Invalid native planar material map dimensions.");
          let offset = 0;
          for (const chart of wave) {
            const size = chart.w * chart.h * 4;
            yield [chart, {
              baseColor: payload.subarray(offset, offset + size),
              normal: payload.subarray(offset + size, offset + size * 2),
              properties: payload.subarray(offset + size * 2, offset + size * 3),
            }];
            offset += size * 3;
          }
          first += wave.length;
        }
      } catch (error) {
        failed = true;
        throw Error("Arena chart wave starting at " + charts[first]?.key + ": " + error.message, { cause: error });
      }
    },
    close: () => lane?.close(failed),
  };
}
