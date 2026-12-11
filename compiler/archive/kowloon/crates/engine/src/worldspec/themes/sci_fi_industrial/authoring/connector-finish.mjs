import {
  createIndustrialFinishMaterial, industrialFinishIds, loadIndustrialFinishMaps, projectIndustrialFinish, styleIndustrialFinish,
} from "./industrial-finishes.mjs";

export const connectorFinishes = loadIndustrialFinishMaps;

const cable = "Power cable | orange jacket";
const strainRelief = "Strain relief | five convolutions";
const rubber = new Set([strainRelief, cable]);
const octagons = new Set(["Housing | armored casting", "Cable clamp | broad octagonal base", "Cable clamp | stepped octagonal cap"]);
const polishedRings = new Map([
  ["Cable gland | compression ring", "gland"],
  ["Coupling | receiver-side retaining band", "retaining"],
  ["Socket | flared receiver", "receiver"],
]);
const socketWhite = new Map([
  ["Socket | ivory casting", [0.83, 0.84, 0.85, 1]],
  ["Socket | warm porcelain enamel", [0.88, 0.89, 0.90, 1]],
]);

export function finishConnector(asset, maps, { brightenPlug = false } = {}) {
  const metalMaterials = new Map(), rubberMaterials = new Map();
  const octagonFinish = createIndustrialFinishMaterial(asset, maps, industrialFinishIds.brushedMetal, { polished: true });
  for (const mesh of asset.getRoot().listMeshes()) {
    const name = mesh.getName();
    const ring = polishedRings.get(name);
    const isRubber = rubber.has(name);
    const materials = isRubber ? rubberMaterials : metalMaterials;
    const id = isRubber ? industrialFinishIds.moldedRubber : industrialFinishIds.brushedMetal;
    const polished = octagons.has(name);
    const specularBands = name === cable;
    for (const primitive of mesh.listPrimitives()) {
      const original = primitive.getMaterial();
      if (!materials.has(original)) materials.set(original,
        createIndustrialFinishMaterial(asset, maps, id, { original, color: socketWhite.get(original.getName()) }));
      const finish = styleIndustrialFinish(polished ? octagonFinish : materials.get(original), id, { polished, ring, specularBands });
      primitive.setMaterial(finish);
      projectIndustrialFinish(asset, primitive, id, { polished, wrapBrush: !!ring || name === strainRelief });
    }
  }
  if (brightenPlug) {
    const materials = new Set(asset.getRoot().listMeshes()
      .flatMap(mesh => mesh.listPrimitives().map(primitive => primitive.getMaterial())));
    for (const material of materials) {
      const [r, g, b, alpha] = material.getBaseColorFactor();
      // Lift dark and middle values gently and roll off toward white.
      const lift = value => value + (1 - value) * (0.004 + 0.19 * value);
      material.setBaseColorFactor([lift(r), lift(g), lift(b), alpha]);
    }
  }
}
