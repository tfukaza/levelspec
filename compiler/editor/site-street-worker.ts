import { splitParcelRoad, type ParcelCrossing } from "../tools/plaza-generator/parcel-road.ts";
import { parcelWalkGates } from "../tools/plaza-generator/parcel-walk.ts";
import type { SurveyParcel, SurveyRoad } from "../tools/plaza-generator/parcel-input.ts";
import type { PlazaParcelRequest } from "../tools/plaza-generator/plan-types.ts";
import type { SitePoint } from "./site-plaza-source.ts";
import { buildFittedParcel, type FittedGeometry, type PriorFit } from "./site-plaza-build.ts";

export type StreetChange = ParcelCrossing & {id:string; walkGates:SitePoint[]; fit?: {request:PlazaParcelRequest; geometry:FittedGeometry}};

/** Fit both sides of every shared street seam before publishing any changes. */
self.onmessage = async ({ data }: MessageEvent<{ parcels: SurveyParcel[]; road: SurveyRoad; fitted:Map<string,PriorFit> }>) => {
  try {
    const routes = splitParcelRoad(data.parcels, data.road);
    const walks = parcelWalkGates(data.parcels, routes);
    const origins = new Map(data.parcels.map(parcel => [parcel.id, parcel.placement]));
    const changes: StreetChange[] = [];
    for (const [id, route] of routes) {
      const [x,y] = origins.get(id)!;
      const walkGates: SitePoint[] = (walks.get(id) ?? []).map(([u,v]) => [u-x,v-y]);
      const change: StreetChange = { id, ...route, walkGates };
      const prior = data.fitted.get(id);
      if (prior) {
        self.postMessage({progress:"Fitting " + id + "…"});
        const request: PlazaParcelRequest = { ...prior.request, entrances:[route.gates[0],route.gates[1]],
          centerline:route.centerline, pathWidth:route.width, walkGates:[] };
        for (let i=0; i<walkGates.length; i+=2) request.walkGates!.push([walkGates[i], walkGates[i+1]]);
        change.fit = { request, geometry:await buildFittedParcel(request,prior) };
      }
      changes.push(change);
    }
    self.postMessage({changes});
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
};
