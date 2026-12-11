import type { BuildRequest } from "../../compiler/studiospec/src/build.ts";

export const upperOffice = {name:"court-office-upper.prefab.json", generator:"construction.framed-window", seed:1,
  parameters:{shell:"upper-storeys",width:22.74,depth:11.7,floors:4}};
export const stairOffice = {name:"maintenance-office.prefab.json", generator:"construction.external-stair", seed:0,
  parameters:{width:15.7,depth:12.67,floors:3}};

/** AML keeps the generator request beside its independently editable prefab. */
export function officeSource({name, ...request}: BuildRequest & {name: string}) {
  return `src="${name}" build='${JSON.stringify(request)}'`;
}
