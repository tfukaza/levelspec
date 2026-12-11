import { readFileSync, writeFileSync } from "node:fs";
import { withMeetingLighting } from "./court-office-meeting-look.ts";
import { generateStoaAml } from "./generate-stoa.ts";
import { publishOffices } from "./office-prefabs.mjs";

const scene = new URL("scene.aml", import.meta.url);
const lighting = new URL("stoa-painterly.lighting.ts", import.meta.url);
const aml = generateStoaAml();
publishOffices(process.argv.includes("--check"));
const existingLighting = readFileSync(lighting, "utf8").replaceAll("\r\n", "\n");
const sceneLighting = withMeetingLighting(existingLighting);
if (process.argv.includes("--check")) {
  if (existingLighting !== sceneLighting) throw new Error("Stoa meeting lighting differs from the room layout. Run port.mjs to regenerate it.");
  if (readFileSync(scene, "utf8").replaceAll("\r\n", "\n") !== aml) {
    throw new Error("Stoa AML differs from the brush port. Run port.mjs to regenerate it.");
  }
} else {
  writeFileSync(scene, aml);
  if (existingLighting !== sceneLighting) writeFileSync(lighting, sceneLighting);
}
