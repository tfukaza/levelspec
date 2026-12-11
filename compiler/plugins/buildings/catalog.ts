import { buildNarrowStepped, narrowSteppedGenerator } from "./narrow-stepped.ts";
import { buildScreenedService, screenedServiceGenerator } from "./screened-service.ts";
import { buildBandedCorner, bandedCornerGenerator } from "./banded-corner.ts";
import { buildDarkRibbon, darkRibbonGenerator } from "./dark-ribbon.ts";
import { buildFramedWindow, framedWindowGenerator } from "./framed-window.ts";
import { buildExternalStair, externalStairGenerator } from "./external-stair.ts";
import { buildTealTower, tealTowerGenerator } from "./teal-tower.ts";
import { buildFramedOffice, framedOfficeGenerator } from "./framed-office.ts";
import { buildingDimensions, type BuildingDimensions } from "./dimensions.ts";
import type { BuildInput } from "../../studiospec/src/build.ts";
import type { Prefab } from "../../studiospec/src/prefab.ts";

type BuildingKit = BuildingDimensions & {
  label: string;
  id: string;
  build: (input: BuildInput) => Prefab;
};

/** The CLI and authoring tools share the same kit identities, sizing and builders. */
export const proceduralKits = {
  "framed-window-office": {
    ...buildingDimensions["framed"], label: "Framed Window office", id: framedWindowGenerator, build: buildFramedWindow,
  },
  "framed-office": {
    ...buildingDimensions["framed"], label: "Framed office envelope", id: framedOfficeGenerator, build: buildFramedOffice,
  },
  "narrow-stepped-midrise": {
    ...buildingDimensions["narrow-stepped-midrise"], label: "Narrow Stepped Midrise", id: narrowSteppedGenerator, build: buildNarrowStepped,
  },
  "screened-service-midrise": {
    ...buildingDimensions["screened-service-midrise"], label: "Screened Service Midrise", id: screenedServiceGenerator, build: buildScreenedService,
  },
  "banded-corner": {
    ...buildingDimensions["banded-corner"], label: "Banded Corner", id: bandedCornerGenerator, build: buildBandedCorner,
  },
  "dark-ribbon-office": {
    ...buildingDimensions["dark-ribbon-office"], label: "Dark Ribbon office", id: darkRibbonGenerator, build: buildDarkRibbon,
  },
  "external-stair-block": {
    ...buildingDimensions["external-stair-block"], label: "External Stair Block", id: externalStairGenerator, build: buildExternalStair,
  },
  "teal-tower": {
    ...buildingDimensions["teal-tower"], label: "Teal Tower", id: tealTowerGenerator, build: buildTealTower,
  },
} satisfies Record<string, BuildingKit>;

export type ProceduralKitId = keyof typeof proceduralKits;

/** Look up the dimension and shell controls for a plan tool. */
export function proceduralKit(id: string): BuildingKit | undefined {
  return Object.hasOwn(proceduralKits, id) ? proceduralKits[id as ProceduralKitId] : undefined;
}

const byGenerator = new Map<string, ProceduralKitId>(Object.entries(proceduralKits).map(([key, kit]) => [kit.id, key as ProceduralKitId]));

/** Find the editable kit for a saved generator request. */
export function proceduralKitId(generator: string): ProceduralKitId | undefined {
  return byGenerator.get(generator);
}
