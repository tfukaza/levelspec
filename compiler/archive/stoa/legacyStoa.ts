// Compatibility for Stoa GLBs published before render and fixture records were explicit.
import { fixturePosition, tubeProfile } from "./fixtureRecords.ts";

const caseProfile = { color: 0xffdbb2, candela: 4.8, range: 2.05, angle: 0.77, penumbra: 0.62 };
const thresholdProfile = { color: 0xffdbb4, candela: 9, range: 3.25, angle: 0.82, penumbra: 0.62 };
const accents = [
  { position: [18.90, 2.08, -3.08], target: [18.43, 1.20, -3.28], ...caseProfile },
  { position: [18.91, 2.06, -4.18], target: [18.49, 1.16, -4.31], ...caseProfile },
  { position: [20.2, 1.95, 11.57], target: [18.59, 0.68, 11.49], ...thresholdProfile },
].map(record => ({ kind: "shop-fixture", accent: true, ...record }));

/** Resolve the legacy display record when an older Stoa glTF lacks the field. */
export function worldRender(sceneName: string | undefined, render: unknown): unknown {
  return render ?? (sceneName === "Stoa" ? { version: 1, effects: ["paintedShopSurfaces", "displayAntialiasing"], outlines: false } : undefined);
}

export function legacyFixtures(sceneName: string | undefined, world: boolean, positions: unknown): unknown {
  if (!world || sceneName !== "Stoa") return positions;
  const fixtures = Array.isArray(positions) ? positions : [];
  const converted = fixtures.map(position => {
    if (!fixturePosition(position)) return position;
    const [x, y, z] = position;
    const liquor = Math.abs(x - 18.07) < 0.15 && z >= 10.4 && z <= 12.65 && y < 2.9;
    return { kind: "shop-fixture", position, target: [x, y - 1, z], ...tubeProfile,
      ...(liquor ? { accentColor: z < 11.5 ? 0xe1ecdc : 0xf3e5cd } : {}) };
  });
  return fixtures.some(record => record?.kind === "shop-fixture") ? converted : [...converted, ...accents];
}
