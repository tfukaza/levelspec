import * as THREE from "three";
import type { RenderItem } from "three/src/renderers/common/Renderer.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import type { SceneMaterial } from "../model/packet.ts";
import { eligibleGeometry, sameFinish } from "./packet-static-batches.ts";

type Pane = THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
const channels = ["position", "normal", "uv", "color"] as const;
type Source = {
  mesh: Pane; geometry: THREE.BufferGeometry; material: THREE.MeshStandardMaterial; version: number;
  planes: [THREE.Plane, THREE.Plane]; attributes: THREE.BufferAttribute[]; revisions: number[]; packedTint?: { color: THREE.Color; opacity: number };
};

function paneMaterial(material: THREE.MeshStandardMaterial) {
  return material.type === "MeshStandardMaterial" && material.visible && material.transparent && !material.depthWrite
    && material.depthTest && material.colorWrite && !material.wireframe && !material.stencilWrite && !material.polygonOffset
    && material.blending === THREE.NormalBlending && !material.alphaTest && !material.alphaHash && !material.alphaToCoverage
    && !material.map && !material.alphaMap && !material.normalMap && !material.bumpMap && !material.roughnessMap
    && !material.metalnessMap && !material.emissiveMap && !material.lightMap && !material.aoMap && !material.displacementMap
    && !material.envMap && !material.clippingPlanes;
}

function sheetPlanes(geometry: THREE.BufferGeometry): [THREE.Plane, THREE.Plane] | undefined {
  const indices = geometry.index!;
  if (indices.count !== 6) return;
  const positions = geometry.getAttribute("position");
  const points = Array.from({ length: 6 }, (_, i) => new THREE.Vector3().fromBufferAttribute(positions, indices.getX(i)));
  const first = new THREE.Plane().setFromCoplanarPoints(points[0], points[1], points[2]);
  const second = new THREE.Plane().setFromCoplanarPoints(points[3], points[4], points[5]);
  if (first.normal.dot(second.normal) < 1 - 1e-8) return;
  const span = Math.max(points[0].distanceTo(points[1]), points[0].distanceTo(points[2]));
  if (points.slice(3).some(p => Math.abs(first.distanceToPoint(p)) > 1e-7 * span)) return;
  return [first, second];
}

function current(s: Source, models: THREE.Group) {
  const { mesh, geometry, material } = s;
  if (mesh.parent !== models || mesh.material !== material || mesh.geometry !== geometry
    || !mesh.visible || mesh.occlusionTest || !paneMaterial(material) || !eligibleGeometry(mesh)) return false;
  if (s.packedTint && (s.packedTint.opacity !== material.opacity || !s.packedTint.color.equals(material.color))) return false;
  if (geometry.index !== s.attributes[0] || geometry.index!.version !== s.revisions[0]) return false;
  for (let i = 0; i < channels.length; i++) {
    const a = geometry.getAttribute(channels[i]);
    if (a !== s.attributes[i + 1] || s.attributes[i + 1].version !== s.revisions[i + 1]) return false;
  }
  return true;
}

/** Store the stock PBR inputs in linear RGBA. A shared original hue remains
 * a material uniform, keeping the same RGB operations on same-color panes.
 */
function packTint(geometry: THREE.BufferGeometry, group: Source[]) {
  const first = group[0].material;
  const material = first.clone();
  const sameColor = group.every(source => source.material.color.equals(first.color));
  if (!sameColor) material.color.setRGB(1, 1, 1);
  material.opacity = 1;
  const rgba = new Float32Array(geometry.getAttribute("color").count * 4);
  let offset = 0;
  for (const source of group) {
    const color = source.geometry.getAttribute("color");
    const tint = source.material.color;
    source.packedTint = { color: tint.clone(), opacity: source.material.opacity };
    for (let i = 0; i < color.count; i++) {
      rgba[offset++] = color.getX(i) * (sameColor ? 1 : tint.r);
      rgba[offset++] = color.getY(i) * (sameColor ? 1 : tint.g);
      rgba[offset++] = color.getZ(i) * (sameColor ? 1 : tint.b);
      rgba[offset++] = (color.itemSize === 4 ? color.getW(i) : 1) * source.material.opacity;
    }
  }
  geometry.setAttribute("color", new THREE.BufferAttribute(rgba, 4));
  return material;
}

/** One immutable vertex allocation per finish and a bounded stream of ordered visible indices.
 * Distinct material runs reuse views into the stream and retain their original places between other objects.
 */
class PaneBuffer {
  readonly sourceIndices: Uint16Array | Uint32Array;
  readonly index: THREE.BufferAttribute;
  private views: Pane[] = [];
  private offset = 0;
  private run = 0;
  private dirtyStart = Infinity;
  private dirtyEnd = 0;

  constructor(readonly geometry: THREE.BufferGeometry, readonly material: THREE.MeshStandardMaterial, readonly packedTint: boolean) {
    // The canonical renderer draws each double-sided source back then front. Each
    // admitted sheet has one facing at this camera so a two-sided single pass
    // preserves original triangle order, even when adjacent sheets face each other.
    this.material.forceSinglePass = true;
    // WebGPU r186 expands unnormalized 16-bit indices to 32 bits on upload. Use
    // that width from the start so every partial write is four-byte aligned.
    if (geometry.index!.array instanceof Uint16Array) {
      geometry.setIndex(new THREE.Uint32BufferAttribute(geometry.index!.array, 1));
    }
    this.index = geometry.index!;
    this.sourceIndices = (this.index.array as Uint16Array | Uint32Array).slice();
    // Static usage uploads when needsUpdate changes; DynamicDrawUsage also uploads unchanged frames.
  }

  begin() { this.offset = 0; this.run = 0; this.dirtyStart = Infinity; this.dirtyEnd = 0; }

  append(paneIndex: number) {
    const data = this.index.array;
    let src = 6 * paneIndex;
    for (let n = 0; n < 6; n++, src++, this.offset++) {
      const value = this.sourceIndices[src];
      if (data[this.offset] === value) continue;
      data[this.offset] = value;
      this.dirtyStart = Math.min(this.dirtyStart, this.offset);
      this.dirtyEnd = this.offset + 1;
    }
  }

  emit(head: RenderItem, count: number): RenderItem {
    const first = head.object as Pane;
    let proxy = this.views[this.run++];
    if (!proxy) {
      const geometry = new THREE.BufferGeometry();
      for (const name of channels) geometry.setAttribute(name, this.geometry.getAttribute(name));
      geometry.setIndex(this.index);
      proxy = new THREE.Mesh(geometry, first.material);
      proxy.name = "packet-glass/" + first.name;
      proxy.matrixAutoUpdate = false;
      this.views.push(proxy);
    }
    proxy.material = this.material;
    proxy.matrixWorld.copy(first.matrixWorld);
    proxy.receiveShadow = first.receiveShadow;
    proxy.userData.worldSpecOutline = first.userData.worldSpecOutline;
    proxy.geometry.setDrawRange(this.offset - count * 6, count * 6);
    return { ...head, object: proxy, geometry: proxy.geometry, material: proxy.material };
  }

  finish() {
    if (this.dirtyStart === Infinity) return 0;
    const count = this.dirtyEnd - this.dirtyStart;
    this.index.addUpdateRange(this.dirtyStart, count);
    this.index.needsUpdate = true;
    return count * this.index.array.BYTES_PER_ELEMENT;
  }

  dispose() {
    for (const mesh of this.views) mesh.geometry.dispose();
    this.geometry.dispose();
    this.material.dispose();
  }
}

type Entry = { source: Source; buffer: PaneBuffer; index: number; };
type TransparentPass = (list: RenderItem[], double: RenderItem[], camera: THREE.Camera, scene: THREE.Scene, lights: unknown) => void;
interface SortedRenderer { _renderTransparents?: TransparentPass; getRenderObjectFunction(): unknown; }

/** Experimental adapter for Three r186's sorted transparent pass. Camera culling, tie-breaking,
 * opaque depth, secondary cameras and compound-transmission backfaces remain renderer-owned.
 */
export class PacketPaneBatches {
  private readonly inverse = new THREE.Matrix4();
  private readonly view = new THREE.Vector3();
  private readonly panes = new Map<THREE.Object3D, Entry>();
  private readonly buffers: PaneBuffer[] = [];
  readonly stats = { eligible: 0, passes: 0, visible: 0, runs: 0, saved: 0, indexBytesUpdated: 0 };

  constructor(private readonly models: THREE.Group, definitions: readonly SceneMaterial[], gpu: ReadonlyMap<THREE.Mesh, THREE.Material>, neutralTint = false) {
    const ids = new Set(definitions.filter(d => (d.alphaMode === "BLEND" || !d.alphaMode && (d.opacity ?? 1) < 1)
      && !d.program && !d.live?.length && !d.lods?.length && !d.shadowOnly && !d.waxFlipbook && !d.foliageLighting).map(d => d.id));
    const equivalent = new Map(definitions.map(({ id, color, opacity, baseColorFactor, ...rest }) => [id, JSON.stringify(rest)]));
    const groups = new Map<string, Source[]>();
    for (const child of models.children) {
      const mesh = child as Pane, id = mesh.userData.source?.material;
      if (!mesh.isMesh || !ids.has(id) || gpu.has(mesh) || mesh.userData.decal || mesh.userData.foliage
        || !(mesh.material instanceof THREE.MeshStandardMaterial) || !paneMaterial(mesh.material) || !eligibleGeometry(mesh)
        || mesh.geometry.index!.count !== 6) continue;
      const geometry = mesh.geometry;
      const planes = sheetPlanes(geometry);
      if (!planes) continue;
      const attributes = [geometry.index!, ...channels.map(name => geometry.getAttribute(name))] as THREE.BufferAttribute[];
      const source = { mesh, geometry, material: mesh.material, version: mesh.material.version, planes, attributes, revisions: attributes.map(a => a.version) };
      const key = neutralTint && mesh.material.vertexColors ? equivalent.get(id)! : id;
      const group = groups.get(key);
      if (group) group.push(source); else groups.set(key, [source]);
    }
    for (const group of groups.values()) {
      if (group.length < 2) continue;
      const packed = mergeGeometries(group.map(s => s.geometry));
      if (!packed) continue;
      const useTint = neutralTint && group.every(s => s.material.vertexColors);
      const material = useTint ? packTint(packed, group) : group[0].material.clone();
      const buffer = new PaneBuffer(packed, material, useTint);
      this.buffers.push(buffer);
      group.forEach((source, index) => this.panes.set(source.mesh, { source, buffer, index }));
    }
    this.stats.eligible = this.panes.size;
  }

  private sorted(list: RenderItem[], double: RenderItem[], camera: THREE.Camera) {
    if (!list.length) return list;
    for (const b of this.buffers) b.begin();
    const perspective = (camera as THREE.PerspectiveCamera).isPerspectiveCamera;
    this.inverse.copy(this.models.matrixWorld).invert();
    if (perspective) this.view.setFromMatrixPosition(camera.matrixWorld).applyMatrix4(this.inverse);
    else camera.getWorldDirection(this.view).transformDirection(this.inverse);
    const output: RenderItem[] = [];
    const backs = new Set(double);
    let first: Entry | undefined, start = 0;
    const flush = (end: number) => {
      if (!first) return;
      if (end - start === 1) output.push(list[start]);
      else {
        for (let i = start; i < end; i++) first.buffer.append(this.panes.get(list[i].object!)!.index);
        output.push(first.buffer.emit(list[start], end - start));
        this.stats.runs++; this.stats.saved += end - start - 1;
      }
      first = undefined;
    };

    for (let i = 0; i < list.length; i++) {
      const item = list[i], entry = item.object && this.panes.get(item.object);
      if (!entry || item.group || backs.has(item) || item.geometry !== entry.source.geometry || item.material !== entry.source.material
        || !current(entry.source, this.models)
        || !sameFinish(entry.source.material, entry.buffer.material, entry.buffer.packedTint)
          || entry.source.material.depthFunc !== entry.buffer.material.depthFunc
          || entry.source.material.premultipliedAlpha !== entry.buffer.material.premultipliedAlpha) {
        flush(i); output.push(item); continue;
      }
      if (entry.source.material.side === THREE.DoubleSide) {
        const [a, b] = entry.source.planes;
        const firstFacing = perspective ? a.distanceToPoint(this.view) : a.normal.dot(this.view);
        const secondFacing = perspective ? b.distanceToPoint(this.view) : b.normal.dot(this.view);
        if (firstFacing * secondFacing <= 1e-18) { flush(i); output.push(item); continue; }
      }
      this.stats.visible++;
      if (first) {
        const a = first.source.mesh, b = entry.source.mesh;
        if (first.buffer !== entry.buffer || item.clippingContext !== list[start].clippingContext
          || item.groupOrder !== list[start].groupOrder || item.renderOrder !== list[start].renderOrder
          || a.receiveShadow !== b.receiveShadow || a.userData.worldSpecOutline !== b.userData.worldSpecOutline
          || a.material.version - first.source.version !== b.material.version - entry.source.version || a.material.premultipliedAlpha !== b.material.premultipliedAlpha || a.material.depthFunc !== b.material.depthFunc
          || !sameFinish(a.material, b.material, first.buffer.packedTint)) flush(i);
      }
      if (!first) { first = entry; start = i; }
    }
    flush(list.length);
    for (const b of this.buffers) this.stats.indexBytesUpdated += b.finish();
    return this.stats.saved ? output : list;
  }

  draw<T>(target: unknown, camera: THREE.Camera, scene: THREE.Scene, render: () => T): T {
    this.stats.passes = this.stats.visible = this.stats.saved = this.stats.runs = this.stats.indexBytesUpdated = 0;
    const r = target as SortedRenderer, original = r._renderTransparents;
    if (THREE.REVISION !== "186" || typeof original !== "function" || !this.panes.size) return render();
    const owned = Object.hasOwn(r, "_renderTransparents");
    let usedStream = false;
    r._renderTransparents = (list, double, cam, world, lights) => {
      const ordinary = world === scene && cam === camera && world.overrideMaterial === null && !r.getRenderObjectFunction();
      if (!ordinary || !list.length || usedStream || (cam as THREE.ArrayCamera).isArrayCamera
        || !(cam as THREE.PerspectiveCamera).isPerspectiveCamera && !(cam as THREE.OrthographicCamera).isOrthographicCamera) {
        original.call(r, list, double, cam, world, lights);
        return;
      }
      // An earlier pass can still have pending commands that read its range.
      // Do not overwrite its shared indices before the renderer submits them.
      usedStream = true;
      this.stats.passes++;
      original.call(r, this.sorted(list, double, cam), double, cam, world, lights);
    };
    try { return render(); } finally {
      if (owned) r._renderTransparents = original; else delete r._renderTransparents;
    }
  }

  dispose() { for (const b of this.buffers) b.dispose(); this.panes.clear(); this.buffers.length = 0; }
}
