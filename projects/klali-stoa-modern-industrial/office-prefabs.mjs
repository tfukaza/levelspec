import { readFileSync, writeFileSync } from "node:fs";
import { buildFramedWindow } from "../../compiler/plugins/buildings/framed-window.ts";
import { buildExternalStair } from "../../compiler/plugins/buildings/external-stair.ts";

export const upperOffice = {name:"court-office-upper.prefab.json", generator:"construction.framed-window", seed:1,
  parameters:{shell:"upper-storeys",width:22.74,depth:11.7,floors:4}};
export const stairOffice = {name:"maintenance-office.prefab.json", generator:"construction.external-stair", seed:0,
  parameters:{width:15.7,depth:12.67,floors:3}};

/** Emit the two reusable building definitions alongside the AML brush port. */
export function publishOffices(check) {
  for (const [source, build] of [[upperOffice,buildFramedWindow],[stairOffice,buildExternalStair]]) {
    const result = build({parameters:source.parameters,seed:source.seed,context:{},signal:new AbortController().signal});
    const file = new URL(source.name,import.meta.url);
    const text = JSON.stringify(result) + "\n";
    if (!check) writeFileSync(file,text);
    else if (readFileSync(file,"utf8").replaceAll("\r\n","\n") !== text) throw Error("Stale generated office " + source.name);
  }
}

export function officeSource({name,...request}) {
  return `src="${name}" build='${JSON.stringify(request)}'`;
}
