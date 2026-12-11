import { DAB_SCENE_VERSION, GAUSSIAN_LAYOUT, MAX_FILE_BYTES, type Clump, type Dab, type DabScene, type DabShell } from "../../generated/contracts/index.ts";

interface Directory {
  version: number;
  batches: [string, number][];
  crowns: [string, number, number, number][];
  shells: [string, number][];
}

/** Read the packed numeric streams by their portable draw roles. */
export function decodeGaussian(buffer: ArrayBuffer): DabScene {
  const view = new DataView(buffer);
  if (view.byteLength < 10 || view.byteLength > MAX_FILE_BYTES || view.getUint32(0) !== GAUSSIAN_LAYOUT.magic) {
    throw Error("Invalid Gaussian draw packet header.");
  }
  const metadataBytes = view.getUint32(4, true);
  let offset = metadataBytes + 8;
  if (metadataBytes < 2 || offset > view.byteLength) throw Error("Invalid Gaussian draw packet directory length.");
  const records: Directory = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(new Uint8Array(buffer, 8, metadataBytes)));
  if (records.version !== DAB_SCENE_VERSION || !Array.isArray(records.batches)
      || !Array.isArray(records.crowns) || !Array.isArray(records.shells)) {
    throw Error("Unsupported Gaussian draw packet directory.");
  }
  const room = (count: number, byteSize: number): void => {
    const end = offset + count * byteSize;
    if (!Number.isSafeInteger(count) || count < 0 || !Number.isSafeInteger(end) || end > view.byteLength) {
      throw Error("Gaussian draw block exceeds its packet bounds.");
    }
  };
  const take = <T>(count: number, byteSize: number, read: () => T): T[] => {
    room(count, byteSize);
    return Array.from({ length: count }, read);
  };
  const f32 = () => { const start = offset; offset += 4; return view.getFloat32(start, true); };
  const f64 = () => { const start = offset; offset += 8; return view.getFloat64(start, true); };
  const byte = () => view.getUint8(offset++);
  const triple = (read: () => number): [number, number, number] => [read(), read(), read()];
  const readDab = (): Dab => {
    const position = triple(f64), major = triple(f64), minor = triple(f64);
    const normal = triple(f64), crownOffset = triple(f64);
    const thickness = f64(), openness = f64(), opacity = f64(), hue = f64();
    const color = triple(byte), patchColor = triple(byte), finePatchColor = triple(byte);
    const flags = byte();
    if (flags & ~GAUSSIAN_LAYOUT.flags) throw Error("Unknown Gaussian draw flags.");
    const draw: Dab = {
      position, major, minor, normal, crownOffset, thickness, openness, opacity, color, patchColor,
      kind: flags & GAUSSIAN_LAYOUT.grass ? "grass" : "leaves",
    };
    if (flags & GAUSSIAN_LAYOUT.interior) draw.interior = true;
    if (flags & GAUSSIAN_LAYOUT.finePigment) draw.finePatchColor = finePatchColor;
    if (flags & GAUSSIAN_LAYOUT.hue) draw.hue = hue;
    return draw;
  };
  const readClump = (): Clump => ({ cluster: f32(), center: triple(f64), axis: triple(f64), along: f64(), across: f64() });
  const readShell = (count: number): DabShell => {
    const positions: DabShell["positions"] = [], normals: DabShell["normals"] = [], hue: number[] = [];
    room(count, GAUSSIAN_LAYOUT.shellVertex);
    for (let i = 0; i < count; i++) {
      positions.push(triple(f32)); normals.push(triple(f32)); hue.push(f32());
    }
    return { positions, normals, hue };
  };
  const batches = Object.fromEntries(records.batches.map(([id, count]) => [id, take(count, GAUSSIAN_LAYOUT.dab, readDab)]));
  const crowns = Object.fromEntries(records.crowns.map(([patch, clumps, interior, tufts]) => [patch, {
    clumps: take(clumps, GAUSSIAN_LAYOUT.clump, readClump),
    interior: take(interior, GAUSSIAN_LAYOUT.dab, readDab),
    tufts: take(tufts, GAUSSIAN_LAYOUT.dab, readDab),
  }]));
  const shells = Object.fromEntries(records.shells.map(([id, count]) => [id, readShell(count)]));
  if (offset !== view.byteLength) throw Error("Unexpected trailing Gaussian draw bytes.");
  return { version: records.version, batches, crowns, shells };
}
