import { compactProfileGeometry as compact } from "superspec/tools/publication/compact-visual.mjs";
import { entityDelivery } from "./graphics-delivery.mjs";

export function compactProfileGeometry(json, preset, profile, read, add,
  policyFor = entityDelivery(profile, preset, json.extras?.superspec?.architecture), options) {
  if (json.extras?.superspec) delete json.extras.superspec.architecture;
  return compact(json,preset,profile,read,add,policyFor,options);
}
