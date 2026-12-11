import type { Generator } from "../studiospec/src/build.ts";
import { buildFramedOffice, framedOfficeGenerator } from "./buildings/framed-office.ts";
import { buildNarrowStepped, narrowSteppedGenerator } from "./buildings/narrow-stepped.ts";
import { buildFramedWindow, framedWindowGenerator } from "./buildings/framed-window.ts";
import { generators as plants } from "./treespec/build.ts";
import { buildBandedCorner, bandedCornerGenerator } from "./buildings/banded-corner.ts";
import { buildDarkRibbon, darkRibbonGenerator } from "./buildings/dark-ribbon.ts";
import { buildExternalStair, externalStairGenerator } from "./buildings/external-stair.ts";
import { buildTealTower, tealTowerGenerator } from "./buildings/teal-tower.ts";
import { buildScreenedService, screenedServiceGenerator } from "./buildings/screened-service.ts";

/** Built into the development tools. Games register the generators their design uses. */
export const generators: ReadonlyMap<string, Generator> = new Map<string, Generator>([
  ...plants,
  [bandedCornerGenerator, buildBandedCorner],
  [darkRibbonGenerator, buildDarkRibbon],
  [externalStairGenerator, buildExternalStair],
  [tealTowerGenerator, buildTealTower],
  [screenedServiceGenerator, buildScreenedService],
  [framedOfficeGenerator, buildFramedOffice],
  [narrowSteppedGenerator, buildNarrowStepped],
  [framedWindowGenerator, buildFramedWindow],
]);
