import { createHash } from "node:crypto";
import { availableParallelism } from "node:os";
import { readFile } from "node:fs/promises";
import { writeImmutable } from "../delivery/immutable-file.mjs";
import { MAX_MATERIALS_OUTPUT, ktx2ReadCommand, runMaterials } from "../delivery/materials-cli.mjs";
import { nativeDeliveryLane } from "../delivery/native-delivery-lane.mjs";

const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");

function textureWorkers(executable, command, size) {
  if (!Number.isSafeInteger(size) || size < 1) throw Error("Choose a positive texture worker count.");
  const workers = [];
  let closed = false;
  function workerForJob() {
    const available = workers.find(worker => !worker.pending);
    if (available) return available;
    if (workers.length < size) {
      const worker = { lane: nativeDeliveryLane(executable, command, "texture"), pending: 0, tail: Promise.resolve() };
      workers.push(worker);
      return worker;
    }
    return workers.reduce((least, worker) => worker.pending < least.pending ? worker : least);
  }
  return {
    async exchange(request, parts, limit) {
      if (closed) throw Error("The native texture codec is closed.");
      const worker = workerForJob();
      worker.pending++;
      const job = worker.tail.then(async () => {
        if (worker.failure) throw worker.failure;
        return worker.lane.exchange(request, parts, limit);
      });
      worker.tail = job.catch(error => { worker.failure = error; });
      try { return await job; }
      finally { worker.pending--; }
    },
    async close(abort = false) {
      closed = true;
      await Promise.all(workers.map(worker => worker.lane.close(Boolean(abort || worker.pending || worker.failure))));
    },
  };
}

const ktx2HeaderBytes = 80;
const positiveInteger = value => Number.isSafeInteger(value) && value > 0;

export function nativeKtx2Reader(executable, size = 1) {
  const workers = textureWorkers(executable, ktx2ReadCommand, size);
  return {
    async header(ktx2) {
      const header = ktx2.subarray(0, ktx2HeaderBytes);
      const { response } = await workers.exchange({ action: "header", bytes: header.byteLength }, [header], 0);
      if (response.error) throw Error(response.error);
      if (![response.width, response.height].every(positiveInteger) || ![response.levels, response.vkFormat, response.supercompression]
        .every(value => Number.isSafeInteger(value) && value >= 0)) throw Error("Native texture reader returned an invalid KTX2 header.");
      const { width, height, levels, vkFormat, supercompression } = response;
      return { width, height, levels, vkFormat, supercompression };
    },
    async decode(ktx2, level = 0) {
      if (!Number.isSafeInteger(level) || level < 0 || level > 0xffffffff) throw Error("Choose a nonnegative KTX2 mip level.");
      if (ktx2.byteLength > MAX_MATERIALS_OUTPUT) throw Error("KTX2 input exceeds the encoded byte budget.");
      const { response, payload } = await workers.exchange({ action: "decode", bytes: ktx2.byteLength, level }, [ktx2], MAX_MATERIALS_OUTPUT);
      if (response.error) throw Error(response.error);
      const { width, height } = response;
      if (![width, height].every(positiveInteger) || payload.byteLength !== width * height * 4) {
        throw Error("Native texture reader returned an incomplete KTX2 image.");
      }
      return { width, height, rgba: payload };
    },
    close: workers.close,
  };
}

export async function nativeTextureCodec(executable, size = Math.max(1, Math.min(availableParallelism() - 2, 10))) {
  const filters = textureWorkers(executable, "filter-delivery-textures", size);
  const stdout = await runMaterials(executable, ["delivery-texture-profiles"]);
  const { recipe, profiles, maxFilterTexels = 12 * 1024 * 1024, maxFilterEdge = 16 * 1024,
    atlasCharts, filterStream, coverageLanczos, encodedPngFilter, maxEncodedPngBytes } = JSON.parse(stdout);
  if (typeof recipe !== "string" || !recipe || !profiles || typeof profiles !== "object"
    || ![maxFilterTexels, maxFilterEdge].every(limit => Number.isSafeInteger(limit) && limit > 0)) throw Error("Native texture codec returned invalid profiles.");
  if (atlasCharts !== undefined && ![atlasCharts?.pixels, atlasCharts?.samples].every(limit => Number.isSafeInteger(limit) && limit > 0)) {
    throw Error("Native texture codec returned invalid chart limits.");
  }
  const active = new Set();
  const ktx2 = nativeKtx2Reader(executable, size);
  let closed = false;
  const validEdge = edge => Number.isSafeInteger(edge) && edge > 0 && edge <= maxFilterEdge;
  // The byte cap also identifies helpers that can request a raw retry without closing the lane.
  const canFilterEncodedPng = bytes => encodedPngFilter === true && filterStream === true
    && positiveInteger(maxEncodedPngBytes) && Number.isSafeInteger(bytes) && bytes >= 26 && bytes <= maxEncodedPngBytes;
  const canFilter = (width, height) => validEdge(width) && validEdge(height) && width * height <= maxFilterTexels;
  function validateFilter(width, height, targetWidth, targetHeight, name) {
    if (closed) throw Error("The native texture codec is closed.");
    if (!Object.hasOwn(profiles, name) || !canFilter(width, height)
      || !validEdge(targetWidth) || !validEdge(targetHeight) || targetWidth > width || targetHeight > height) {
      throw Error("Native texture filter requires a known profile and complete RGBA8 rows at supported dimensions.");
    }
  }
  async function filterFramed(request, bytes, limit) {
    const { payload } = await filters.exchange(request, [bytes], limit);
    if (payload.length !== limit) throw Error("Native texture filter returned an incomplete image.");
    return payload;
  }

  return {
    size, profiles, recipe, atlasCharts, ktx2, filterStream: filterStream === true,
    coverageLanczos: coverageLanczos === true && filterStream === true,
    encodedPngFilter: canFilterEncodedPng(26),
    canFilter, canFilterEncodedPng,
    key(rgba, width, height, name) {
      return createHash("sha256").update(recipe).update("\0" + JSON.stringify(profiles[name]))
        .update(`\0${width}x${height}\0`).update(rgba).digest("hex");
    },
    encode(rgba, width, height, name) {
      if (closed) return Promise.reject(Error("The native texture codec is closed."));
      return runMaterials(executable, ["encode-delivery-texture", name, String(width), String(height)], rgba, active);
    },
    async filter(rgba, width, height, targetWidth, targetHeight, name, lanczos = false) {
      validateFilter(width, height, targetWidth, targetHeight, name);
      if (rgba.byteLength !== width * height * 4) {
        throw Error("Native texture filter requires a known profile and complete RGBA8 rows at supported dimensions.");
      }
      if (lanczos && (coverageLanczos !== true || filterStream !== true || profiles[name].role !== "pigment"
        || targetWidth * 4 < width || targetHeight * 4 < height)) {
        throw Error("Native Lanczos coverage filtering requires a capable executable and pigment reduced by at most four.");
      }
      const source = [width, height], target = [targetWidth, targetHeight], limit = targetWidth * targetHeight * 4;
      const request = { source, target, profile: name, ...(lanczos ? { coverageLanczos: true } : {}) };
      if (filterStream === true) return filterFramed(request, rgba, limit);
      const filtered = await runMaterials(executable, ["filter-delivery-texture", name, ...source.map(String), ...target.map(String)], rgba, active);
      if (filtered.length !== limit) throw Error("Native texture filter returned an incomplete image.");
      return filtered;
    },
    async filterOpaquePng(png, width, height, targetWidth, targetHeight, name) {
      validateFilter(width, height, targetWidth, targetHeight, name);
      if (!canFilterEncodedPng(png.byteLength)) throw Error("Encoded PNG filtering requires a capable executable and a supported byte length.");
      const limit = targetWidth * targetHeight * 4;
      const { response, payload } = await filters.exchange(
        { source: [width, height], target: [targetWidth, targetHeight], profile: name, encodedPngBytes: png.byteLength },
        [png], limit);
      if (response.retryRaw === true && !payload.length) return undefined;
      if (response.retryRaw !== undefined || payload.length !== limit) throw Error("Native texture filter returned an invalid image reply.");
      return payload;
    },
    async close(abort = false) {
      closed = true;
      await Promise.all([
        ...[...active].map(child => new Promise(done => { child.once("close", done); child.kill(); })),
        filters.close(abort), ktx2.close(abort),
      ]);
    },
  };
}

/** Verify or commit one content-addressed native output. A payload without a receipt is adopted
 * only if deterministic re-encoding verifies its exact bytes. */
export async function nativeTextureArtifact(path, key, encode) {
  const optional = file => readFile(file).catch(error => { if (error.code !== "ENOENT") throw error; });
  const receiptPath = `${path}.json`;
  const [cached, description] = await Promise.all([optional(path), optional(receiptPath)]);
  if (description && cached) {
    let receipt;
    try { receipt = JSON.parse(description); }
    catch { throw Error(`Invalid native texture receipt ${receiptPath}.`); }
    if (receipt?.key !== key || receipt.bytes !== cached.length || receipt.sha256 !== sha256(cached)) throw Error(`Invalid native texture receipt ${receiptPath}.`);
    return { bytes: cached, reused: true };
  }
  const bytes = await encode();
  const receipt = Buffer.from(JSON.stringify({ key, bytes: bytes.length, sha256: sha256(bytes) }));
  if (cached && !cached.equals(bytes)) throw Error(`Occupied native texture differs from its source ${path}.`);
  if (description && !description.equals(receipt)) throw Error(`Occupied native texture receipt differs ${receiptPath}.`);
  await writeImmutable(path, bytes);
  await writeImmutable(receiptPath, receipt);
  return { bytes, reused: false };
}
