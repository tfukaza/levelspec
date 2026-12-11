import type { Point } from "./geometry.ts";
import type { sitePaving } from "./paving.ts";
type Paving = ReturnType<typeof sitePaving>;

const num = (value: number) => String(Number(value.toFixed(5)));

function grateDrawing({ size: [length, depth], fill, frame, bars }: Paving["insets"][number]) {
  const count = Math.floor((length - frame.width * 2 - bars.skew) / bars.pitch);
  const panel = (inset: number) =>
    `x="${num(inset - length / 2)}" y="${num(inset - depth / 2)}" width="${num(length - 2 * inset)}" height="${num(depth - 2 * inset)}"`;
  const hatch = Array.from({ length: count }, (_, i) => {
    const x = (i - (count - 1) / 2) * bars.pitch - bars.skew / 2;
    return `M${num(x)} ${num(-bars.length / 2)}l${num(bars.skew)} ${num(bars.length)}`;
  }).join("");
  return `<rect ${panel(0)} fill="${fill}"/>
    <path d="${hatch}" fill="none" stroke="${bars.color}" stroke-width="${num(bars.width)}"/>
    <rect ${panel(frame.width / 2)} fill="none" stroke="${frame.color}" stroke-width="${num(frame.width)}"/>`;
}

function insetUse(id: string, role: string, [x, y]: Point, rotationRadians: number) {
  return `<use href="#${id}" data-role="${role}" transform="translate(${num(x)} ${num(-y)}) rotate(${num(-rotationRadians * 180 / Math.PI)})"/>`;
}

export function floorInsetDrawing(pattern: Paving) {
  const grates = new Map<string,string>();
  let definitions = "";
  let placements = "";
  for (const grate of pattern?.insets ?? []) {
    const { size, fill, frame, bars } = grate;
    // Legacy drawings carry their own bar profile and finish. Group by the
    // inputs that draw the grate, even if two records have the same asset ID.
    const key = JSON.stringify([size, fill, frame.width, frame.color, bars.skew, bars.pitch, bars.length, bars.width, bars.color]);
    let id = grates.get(key);
    if (!id) {
      id = `floor-grate-${grates.size}`;
      grates.set(key, id);
      definitions += `<g id="${id}">${grateDrawing(grate)}</g>`;
    }
    placements += insetUse(id, grate.kind, grate.center, grate.rotationRadians);
  }
  const plates = pattern?.accessPlates;
  if (plates?.centers.length) {
    const id = "access-plate-400";
    // Cast-in frame, flush steel lid, and opposed recessed lifting sockets.
    definitions += `<g id="${id}"><rect x="-.2" y="-.2" width=".4" height=".4" fill="#58615c"/>
      <rect x="-.161" y="-.161" width=".322" height=".322" fill="#a5aaa4"/>
      <path d="M-.118 -.104h.051m.134 .208h.051" stroke="#68716b" stroke-width=".025"/></g>`;
    placements += plates.centers.map(center => insetUse(id, "access-plate", center, pattern.rotationRadians)).join("");
  }
  return { definitions, placements };
}
