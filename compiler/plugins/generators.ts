import type { Generator } from "../studiospec/src/build.ts";
import { proceduralKits } from "./buildings/catalog.ts";
import { generators as plants } from "./treespec/build.ts";

/** Generators available in the development CLI and browser prefab editor. */
export const generators: ReadonlyMap<string, Generator> = new Map<string, Generator>([
  ...plants,
  ...Object.values(proceduralKits).map(kit => [kit.id, kit.build] as const),
]);
