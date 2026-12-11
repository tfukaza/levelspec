type Expression = string | number;

interface WallFeature {
  name: string;
  part: string;
  points: Expression[][];
  when?: string;
  repeat?: { name: string; count: Expression };
  zone?: { length: Expression; seed: Expression; depth?: number };
}

interface SharedFacade {
  parameters: Record<string, unknown>;
  features: WallFeature[];
}

interface BuildingKit {
  parts: { id: string; generator: { entry: string; parameters: Record<string, unknown> } }[];
}

interface RoundWall {
  parts: { id: string; generator: { rings?: { name: string; at: unknown[] }[] };
    zones?: { name: string; below: string; length: Expression; u0: unknown }[] }[];
}

export const ultraWallDeposits = {
  entry: "@kowloon/layers/grime/wall-deposits.material.ts",
  parameters: {},
  seed: 19,
  follow: {
    fixture: ["drip", "runoff-sill", "ledge"],
    ledge: ["wall-ledge", "runoff-coping"],
    corner: ["wall-corner", "wall-recess"],
  },
};

/** Adds finish receivers to virtual copies of the shared kit. No new parts or surfaces. */
export function useUltraWallCorners(building: BuildingKit, facade: SharedFacade, entry: string): void {
  const kit = building.parts.find(part => part.id === "kit");
  if (!kit) throw Error("The shared Kowloon façade is missing");
  kit.generator.entry = entry;
  Object.assign(kit.generator.parameters, {
    weatherStart: { expr: "(e_previous_cut == 0) * select(e_miter_start > 0.08, 1, -(e_miter_start < -0.08))" },
    weatherEnd: { expr: "(e_cut == 0) * select(e_miter_end > 0.08, 1, -(e_miter_end < -0.08))" },
  });
  Object.assign(facade.parameters, {
    weatherStart: { type: "integer", default: 0, min: -1, max: 1 },
    weatherEnd: { type: "integer", default: 0, min: -1, max: 1 },
  });

  // Give the first and last bay the envelope's actual corner, instead of taking every panel
  // edge as an arris. The lower ground-floor wall and an overbuilt wall lie on different planes.
  const atEnd = "select(side, weatherEnd, weatherStart)";
  const ends = { name: "side", count: 2 };
  for (const [name, direction] of [["wall-corner", 1], ["wall-recess", -1]] as const) {
    const followsTurn = `${atEnd} == ${direction}`;
    facade.features.push(
      { name, part: "parapet", when: followsTurn, repeat: ends,
        points: [["width * side", "upperSetback", "upperBase"], ["width * side", "upperSetback", "roof + parapet"]] },
      { name, part: "parapet", when: `hasGround * (${followsTurn})`, repeat: ends,
        points: [["width * side", 0, 0], ["width * side", 0, "upperBase"]] },
    );
  }
  facade.features.push(
    { name: "wall-ledge", part: "coping",
      points: [[0, "upperSetback", "roof + parapet"], ["width", "upperSetback", "roof + parapet"]],
      zone: { length: 0.73, seed: "facadeSeed" } },
    { name: "wall-ledge", part: "roof-eave",
      points: [["bandInset", "upperSetback", "roof + 0.075"], ["width - bandInset", "upperSetback", "roof + 0.075"]],
      zone: { length: 0.77, seed: "facadeSeed + 1" } },
    { name: "wall-ledge", part: "storey-band-{j}", repeat: { name: "j", count: "upperFloors" },
      points: [["bandInset", "upperSetback", "upperBase + 0.005 + j * 3"],
        ["width - bandInset", "upperSetback", "upperBase + 0.005 + j * 3"]],
      zone: { length: "0.35 + random(facadeSeed, j, 145) * 0.43", seed: "facadeSeed * 13 + j" } },
  );
}

/** Carry the curved wall's stain from the balcony attachment instead of its chart seam. */
export function useUltraRoundWallWeathering(corner: RoundWall): void {
  const wall = corner.parts.find(part => part.id === "wall");
  if (!wall?.generator.rings || !wall.zones) throw Error("The curved Kowloon wall is missing");
  for (let floor = 0; floor < 3; floor++) {
    const ring = "wall-balcony-" + floor;
    const soffit = `select(verandah * (upperFloors > ${floor}), upperBase + ${floor} * storyHeight - 0.21, -2)`;
    wall.generator.rings.push({ name: ring, at: [0, soffit] });
    wall.zones.push({ name: "wall-ledge", below: ring, length: 0.66, u0: { parameter: "u0" } });
  }
}
