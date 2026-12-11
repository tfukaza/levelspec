import type { Point, Point3 } from "./level-plan-source.ts";

export const plantAssets = {
  "@standard/trees/industrial-courtyard/painterly-young.tree.json": "Young courtyard tree",
  "@standard/trees/industrial-courtyard/painterly.tree.json": "Mature courtyard tree",
  "@standard/trees/painterly/boxwood-mound.tree.json": "Boxwood mound",
  "@standard/grass/painted.grass.json": "Painted lawn",
} as const;

type PlantAsset = keyof typeof plantAssets;

export type Plant = {
  asset: PlantAsset;
  position: Point3;
  yaw: number;
  scale: Point3;
  patch?: Point;
};

export function printPlant(plant: Plant, index: number): string {
  const patch = plant.patch ? ` width="${plant.patch[0]}" depth="${plant.patch[1]}"` : "";
  return `  <foliage id="plant-${index + 1}" src="${plant.asset}" position="${plant.position.join(" ")}" rotation="0 0 ${plant.yaw}" scale="${plant.scale.join(" ")}"${patch}/>`;
}

export function readPlant(element: Element): Plant | undefined {
  const asset = element.getAttribute("src") as PlantAsset;
  const position = vector(element.getAttribute("position"));
  const scale = vector(element.getAttribute("scale"));
  const rotation = vector(element.getAttribute("rotation"));
  if (!Object.hasOwn(plantAssets, asset) || !position || !scale || scale.some(axis => axis <= 0) ||
      !rotation || rotation[0] !== 0 || rotation[1] !== 0) return;
  const plant: Plant = { asset, position, yaw: rotation[2], scale };
  if (asset.endsWith(".grass.json")) {
    const width = Number(element.getAttribute("width"));
    const depth = Number(element.getAttribute("depth"));
    if (scale.some(axis => axis !== 1) || ![width, depth].every(value => Number.isFinite(value) && value > 0)) return;
    plant.patch = [width, depth];
  }
  return plant;
}

function vector(attribute: string | null): Point3 | undefined {
  const values = attribute?.trim().split(/\s+/).map(Number);
  if (values?.length === 3 && values.every(Number.isFinite)) return values as Point3;
}
