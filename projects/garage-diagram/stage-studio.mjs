import { fileURLToPath } from "node:url";
import { stageLevel } from "../../tools/stage-level.mjs";

const output = process.argv[2] ?? fileURLToPath(new URL("../../generated/garage-diagram/studio/project.studio.json", import.meta.url));
console.log(await stageLevel(new URL("./",import.meta.url),output));
