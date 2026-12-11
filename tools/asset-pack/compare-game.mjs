import assert from "node:assert/strict";
import { openAsBlob } from "node:fs";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { Matrix4, Vector3, Euler, Quaternion } from "three";
import { MeshoptDecoder } from "meshoptimizer";
import { createProject, importAssetPack, openProjectFiles, resolveProjectPrefab } from "@superspec/studio/project";

const decode = (bytes) => JSON.parse(new TextDecoder().decode(bytes));
const axis = new Matrix4().makeRotationX(Math.PI / 2);
function transform(n) {
  if (n.matrix) return new Matrix4().fromArray(n.matrix);
  const t = n.transform ?? n,
    r = t.rotation ?? [0, 0, 0];
  const q =
    r.length === 4
      ? new Quaternion(...r)
      : new Quaternion().setFromEuler(new Euler(...r.map((a) => (a * Math.PI) / 180), "ZYX"));
  const local = new Matrix4().compose(
    new Vector3(...(t.position ?? t.translation ?? [0, 0, 0])),
    q,
    new Vector3(...(t.scale ?? [1, 1, 1])),
  );
  return n.frame ? local.premultiply(new Matrix4().fromArray(n.frame)) : local;
}
/** Independent world-metre comparison, tolerant of Float32 packing and index reordering during batching. */
class Triangles {
  buckets = new Map();
  count = 0;
  add(tri) {
    const center = [0, 1, 2].map((c) => (tri[c] + tri[c + 3] + tri[c + 6]) / 3);
    const key = center.map((x) => Math.floor(x * 50)).join("/");
    if (!this.buckets.has(key)) this.buckets.set(key, []);
    this.buckets.get(key).push(tri);
    this.count++;
  }
  match(tri) {
    const eps = 0.00004;
    const cells = [0, 1, 2].map((c) => {
      const value = (tri[c] + tri[c + 3] + tri[c + 6]) / 3;
      return [...new Set([Math.floor((value - eps) * 50), Math.floor((value + eps) * 50)])];
    });
    let best;
    for (const x of cells[0])
      for (const y of cells[1])
        for (const z of cells[2]) {
          const key = [x, y, z].join("/"),
            bucket = this.buckets.get(key);
          if (!bucket) continue;
          for (const [i, ref] of bucket.entries())
            for (const start of [0, 1, 2])
              for (const step of [-1, 1]) {
                let error = 0;
                for (let c = 0; c < 9; c++) {
                  error = Math.max(
                    error,
                    Math.abs(tri[c] - ref[((start + Math.floor(c / 3) * step + 3) % 3) * 3 + (c % 3)]),
                  );
                  if (error > (best?.error ?? eps)) break;
                }
                if (error <= (best?.error ?? eps)) best = { bucket, key, i, error };
              }
        }
    if (best) {
      const { bucket, key, i } = best;
      bucket[i] = bucket.at(-1);
      bucket.pop();
      this.count--;
      if (!bucket.length) this.buckets.delete(key);
      return;
    }
    assert.fail("Published geometry differs at " + JSON.stringify(tri));
  }
}
function glb(bytes) {
  const header = new DataView(bytes.buffer, bytes.byteOffset);
  const end = 20 + header.getUint32(12, true),
    doc = decode(bytes.subarray(20, end)),
    bin = bytes.subarray(end + 8),
    views = new Map();
  function view(i) {
    if (!views.has(i)) {
      const v = doc.bufferViews[i],
        ext = v.extensions?.EXT_meshopt_compression;
      if (ext) {
        const data = new Uint8Array(ext.count * ext.byteStride);
        MeshoptDecoder.decodeGltfBuffer(
          data,
          ext.count,
          ext.byteStride,
          bin.subarray(ext.byteOffset ?? 0, (ext.byteOffset ?? 0) + ext.byteLength),
          ext.mode,
          ext.filter,
        );
        views.set(i, new DataView(data.buffer));
      } else views.set(i, new DataView(bin.buffer, bin.byteOffset + (v.byteOffset ?? 0), v.byteLength));
    }
    return views.get(i);
  }
  const size = { 5121: 1, 5123: 2, 5125: 4, 5126: 4 },
    get = { 5121: "getUint8", 5123: "getUint16", 5125: "getUint32", 5126: "getFloat32" };
  function stream(id, width) {
    const a = doc.accessors[id],
      data = view(a.bufferView),
      stride = doc.bufferViews[a.bufferView].byteStride ?? width * size[a.componentType];
    return (i, c = 0) => data[get[a.componentType]]((a.byteOffset ?? 0) + stride * i + c * size[a.componentType], true);
  }
  return { doc, stream };
}
function measure(project, visual, collision) {
  const index = new Map(project.assets.map((a) => [a.id, a])),
    cache = new Map(),
    result = { visual: { draws: 0, triangles: 0 }, collision: { draws: 0, triangles: 0 }, navigation: [] };
  const p = new Vector3();
  function visitObject(n, frame) {
    const matrix = frame.clone().multiply(transform(n));
    for (const component of n.components ?? []) {
      const asset = index.get(component.config?.asset);
      if (component.type === "navigation.mesh") result.navigation.push(decode(asset.files[asset.entry]));
      const role = { "render.model": "visual", "collision.model": "collision" }[component.type];
      if (!role) continue;
      if (!cache.has(asset.id)) cache.set(asset.id, glb(asset.files[asset.entry]));
      const { doc, stream } = cache.get(asset.id),
        target = result[role],
        collect = role === "visual" ? visual : collision;
      function visitNode(i, world) {
        const node = doc.nodes[i],
          local = world.clone().multiply(transform(node));
        if (node.mesh !== undefined)
          for (const part of doc.meshes[node.mesh].primitives) {
            assert.equal(part.mode ?? 4, 4);
            assert(!node.extensions?.EXT_mesh_gpu_instancing, "reference verifier requires expanded instance nodes");
            const total = doc.accessors[part.indices ?? part.attributes.POSITION].count;
            target.draws++;
            target.triangles += total / 3;
            if (!collect) continue;
            const pos = stream(part.attributes.POSITION, 3),
              idx = part.indices === undefined ? (i) => i : stream(part.indices, 1);
            for (let k = 0; k < total; k += 3) {
              const tri = [];
              for (let j = 0; j < 3; j++) {
                const v = idx(k + j);
                p.set(pos(v), pos(v, 1), pos(v, 2)).applyMatrix4(local);
                tri.push(p.x, p.y, p.z);
              }
              collect(tri);
            }
          }
        node.children?.forEach((id) => visitNode(id, local));
      }
      for (const id of doc.scenes[doc.scene ?? 0].nodes ?? []) visitNode(id, matrix.clone().multiply(axis));
    }
    n.children?.forEach((child) => visitObject(child, matrix));
  }
  for (const o of project.scenes[project.startupScene].objects) {
    const root = resolveProjectPrefab(project, o.prefab).root;
    root.transform = { ...root.transform, ...o.transform };
    visitObject(root, new Matrix4());
  }
  return result;
}
export async function compareGame(pack, path) {
  await MeshoptDecoder.ready;
  const imported = await importAssetPack(createProject("comparison"), await openAsBlob(pack));
  imported.project.scenes.main.objects = [{ id: "level", prefab: imported.entries[0] }];
  const game = decode(await readFile(resolve(path, "game.json"))),
    near = new Triangles();
  const source = measure(imported.project, (t) => near.add(t));
  const result = {};
  for (const [tier, entry] of Object.entries(game.tiers)) {
    const manifest = await readFile(resolve(path, entry)),
      paths = new Set(decode(manifest).assets.flatMap((a) => Object.values(a.files)));
    const files = new Map([["project.superspec.json", manifest]]);
    let deliveryBytes = manifest.length;
    for (const p of paths) {
      const b = await readFile(resolve(path, p));
      deliveryBytes += b.length;
      files.set(p, p.endsWith(".gz") ? gunzipSync(b) : b);
    }
    const canonical = new Triangles();
    measure(imported.project, undefined, (t) => canonical.add(t));
    const target = measure(openProjectFiles(files), tier === "high" ? (t) => near.match(t) : undefined, (t) =>
      canonical.match(t),
    );
    assert.equal(canonical.count, 0, tier + " collision coverage");
    assert.deepEqual(target.collision.triangles, source.collision.triangles);
    assert.deepEqual(target.navigation, source.navigation, tier + " sampled navigation");
    result[tier] = { deliveryBytes, visual: target.visual, collision: target.collision };
  }
  assert.equal(near.count, 0, "unmatched authored high-tier visual triangles");
  return result;
}
if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  if (process.argv.length !== 4) throw Error("Usage: compare-game.mjs <level.sspack> <published-game-folder>");
  console.log(JSON.stringify(await compareGame(process.argv[2], process.argv[3])));
}
