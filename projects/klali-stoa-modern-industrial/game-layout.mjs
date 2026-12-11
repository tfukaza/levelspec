import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { compileLayout } from "../../../klali/tools/compile-map.ts";
import stoa from "../../../klali/src/maps/stoa.ts";
import { STOA_BRUSH_LAYOUT } from "../../../klali/src/net/stoaBrush.ts";
import survey from "./layout.json" with { type: "json" };

// The visible offices use the original solid brush proxies. Verify the engine's
// actual movement and bot layout against the frozen geometry used by the port.
const { layout } = compileLayout({ ...stoa, brushes: survey.brushes, tSpawns: survey.tSpawns, ctSpawns: survey.ctSpawns });
assert.deepEqual(layout, STOA_BRUSH_LAYOUT, "The port and Klali must agree on collision, spawns and navigation");
if (process.argv.length !== 3) throw Error("Usage: tsx game-layout.mjs OUTPUT.json");
await writeFile(process.argv[2], JSON.stringify(layout) + "\n");
