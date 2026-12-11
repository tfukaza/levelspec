import { readFileSync, writeFileSync } from "node:fs";
import { proceduralKits, proceduralKitId } from "../../compiler/plugins/buildings/catalog.ts";
import { upperOffice, stairOffice } from "./offices.ts";

/** Emit the two reusable building definitions alongside the AML brush port. */
export function publishOffices(check) {
  for (const source of [upperOffice, stairOffice]) {
    const kit = proceduralKits[proceduralKitId(source.generator)];
    if (!kit) throw Error("Unknown Stoa building generator " + source.generator);
    const result = kit.build({parameters:source.parameters,seed:source.seed,context:{},signal:new AbortController().signal});
    const file = new URL(source.name,import.meta.url);
    const text = JSON.stringify(result) + "\n";
    if (!check) writeFileSync(file,text);
    else if (readFileSync(file,"utf8").replaceAll("\r\n","\n") !== text) throw Error("Stale generated office " + source.name);
  }
}
