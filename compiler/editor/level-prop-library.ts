import type { Prefab } from "../studiospec/src/prefab.ts";
import factoryColumn from "../crates/engine/src/studiospec/assets/industrial/factory-column.prefab.json" with { type: "json" };
import factoryWall from "../crates/engine/src/studiospec/assets/industrial/factory-wall.prefab.json" with { type: "json" };
import factoryWallRun from "../crates/engine/src/studiospec/assets/industrial/factory-wall-run.prefab.json" with { type: "json" };
import pipeFence from "../crates/engine/src/studiospec/assets/industrial/pipe-fence.prefab.json" with { type: "json" };
import ribbedProfile from "../crates/engine/src/studiospec/assets/industrial/ribbed-profile.prefab.json" with { type: "json" };
import steelMember from "../crates/engine/src/studiospec/assets/industrial/steel-member.prefab.json" with { type: "json" };
import workstation from "../crates/engine/src/studiospec/assets/industrial/workstation.prefab.json" with { type: "json" };
import pallets from "../crates/engine/src/studiospec/assets/plaza/pallets.prefab.json" with { type: "json" };
import bollard from "../crates/engine/src/studiospec/assets/plaza/bollard.prefab.json" with { type: "json" };
import bench from "../crates/engine/src/studiospec/assets/wood/bench.prefab.json" with { type: "json" };
import courtyardWindow from "../crates/engine/src/studiospec/assets/window/courtyard-window.prefab.json" with { type: "json" };

export const propAssets = {
  "@standard/industrial/factory-column.prefab.json": "Steel column",
  "@standard/industrial/factory-wall.prefab.json": "Factory wall bay",
  "@standard/industrial/factory-wall-run.prefab.json": "Factory wall run",
  "@standard/industrial/pipe-fence.prefab.json": "Industrial pipe fence",
  "@standard/industrial/ribbed-profile.prefab.json": "Ribbed cladding",
  "@standard/industrial/steel-member.prefab.json": "Steel member",
  "@standard/industrial/workstation.prefab.json": "Workstation",
  "@standard/plaza/pallets.prefab.json": "Pallet stack",
  "@standard/plaza/bollard.prefab.json": "Bollard",
  "@standard/wood/bench.prefab.json": "Timber bench",
  "@standard/window/courtyard-window.prefab.json": "Courtyard windows",
} as const;

const prefabs = new Map<string, Prefab>([
  ["@standard/industrial/factory-column.prefab.json", factoryColumn as Prefab],
  ["@standard/industrial/factory-wall.prefab.json", factoryWall as Prefab],
  ["@standard/industrial/factory-wall-run.prefab.json", factoryWallRun as Prefab],
  ["@standard/industrial/pipe-fence.prefab.json", pipeFence as Prefab],
  ["@standard/industrial/ribbed-profile.prefab.json", ribbedProfile as Prefab],
  ["@standard/industrial/steel-member.prefab.json", steelMember as Prefab],
  ["@standard/industrial/workstation.prefab.json", workstation as Prefab],
  ["@standard/plaza/pallets.prefab.json", pallets as Prefab],
  ["@standard/plaza/bollard.prefab.json", bollard as Prefab],
  ["@standard/wood/bench.prefab.json", bench as Prefab],
  ["@standard/window/courtyard-window.prefab.json", courtyardWindow as Prefab],
]);

export function propConfigOverrides(asset: string, parameters: unknown) {
  const parts = prefabs.get(asset)?.root.components ?? [];
  return Object.fromEntries(parts.filter(c => c.type === "render.model" || c.type === "collision.geometry")
    .map(c => [c.id, {parameters}]));
}
