import type { Point } from "./geometry.ts";
import type { LayoutOptions, PlazaRoute, PlazaLayout, PlazaProp, Region, Marking } from "./plan-types.ts";
import { entranceLabel, gardenStyles } from "./plan-types.ts";
import { siteEdging } from "./edging.ts";
import { composeYard } from "./yard.ts";
import { fitTruckCourt } from "./truck-court.ts";
import { yardDecals } from "./yard-decals.ts";
import { apronHatching } from "./apron-hatching.ts";
import { area, bounds, edges, overlaps, polyline } from "./geometry.ts";
import { composeGardenBlocks, gardenNetwork } from "./garden-blocks.ts";
import { hasBridgeLanding } from "./garden-types.ts";
import { hasSideRooms } from "./aprons.ts";
import { stoaMetricKit } from "./metric-kit.ts";
import { composeOpenArea } from "./open-area.ts";
import { composePlaza } from "./plaza.ts";
import { composePlots } from "./plot-shapes.ts";
import { floorFinishes } from "./floor-finish.ts";
import { pavingToneVariation, promenadeTreatment, sitePaving } from "./paving.ts";
import { planRoad } from "./route.ts";

export const themes = {
  "stoa-plaza": { label: "Park & plaza", pathWidth: 4.8, routeRole: "pedestrian-crossing" },
  "industrial-yard": { label: "Industrial Yard", pathWidth: 6, routeRole: "travel-lane" },
};

function randomFrom(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let bits = Math.imul(state ^ (state >>> 15), state | 1);
    bits ^= bits + Math.imul(bits ^ (bits >>> 7), bits | 61);
    return ((bits ^ (bits >>> 14)) >>> 0) / 4294967296;
  };
}

const densities = new Set(["sparse", "standard", "dense"]);

function crossing(boundary: Point[], entrances: Point[], pathWidth: number, role: string, plaza: boolean, dimensions: typeof stoaMetricKit | undefined, roadShape: LayoutOptions["roadShape"], centerlineGuide: Point[] | undefined): PlazaRoute {
  if (!(pathWidth >= 2 && pathWidth <= 12)) throw new Error("Set a path width of 2–12 m.");
  if (!Array.isArray(entrances) || entrances.length !== 2 ||
      entrances.some((point) => !Array.isArray(point) || point.length !== 2 || !point.every(Number.isFinite))) {
    throw new Error("Choose two entrances to generate a crossing.");
  }
  const path = planRoad(boundary, entrances, pathWidth, plaza, roadShape, centerlineGuide);
  if (!path) throw new Error("Could not find a clear route at this width. Narrow the path or move an entrance.");
  const { centerline, fittedStyle } = path;
  return {
    role, centerline, fittedStyle, width: pathWidth, ...("surveyCenterline" in path && {surveyCenterline: path.surveyCenterline}),
    treatment: plaza ? promenadeTreatment(boundary, centerline, pathWidth, dimensions)
      : { kind: "lane", edgeWidth: 0.13 },
  };
}

export function generateLayout({
  boundary, entrances, theme, seed, longestSide, pathWidth, density, metricKit, circulation = entrances.length ? "crossing" : "open", yardProgram = "logistics",
  floorPattern = "auto", surfaceMaterial = "site", roadShape = "direct", plotShape = "site", courtMode = "none", pavingFrame, centerline, gardenStyle = "auto",
}: LayoutOptions): PlazaLayout {
  const preset = Object.hasOwn(themes, theme) && themes[theme];
  if (!preset || !Number.isInteger(seed) || seed < 0 || seed > 0xffffffff ||
      !(longestSide >= 10 && longestSide <= 200) || !(densities.has(density) || (circulation === "open" && density === "none"))) {
    throw new Error("Set a longest side of 10–200 m and a whole-number seed.");
  }
  if (circulation !== "crossing" && circulation !== "open") throw new Error("Choose a circulation mode.");
  if (!["auto", "staggered", "bands", "concrete"].includes(floorPattern)) throw new Error("Choose a floor pattern.");
  if (surfaceMaterial !== "site" && !Object.hasOwn(floorFinishes, surfaceMaterial)) throw new Error("Choose a floor material.");
  if (!["direct", "sweep", "offset"].includes(roadShape)) throw new Error("Choose a road shape.");
  if (!["site", "chamfered", "rounded"].includes(plotShape)) throw new Error("Choose a plot shape.");
  const plaza = theme === "stoa-plaza";
  if (plaza && !Object.hasOwn(gardenStyles, gardenStyle)) throw Error("Choose a garden layout.");
  const yard = !plaza && circulation === "crossing";
  if (yard && !["none", "parking", "offloading"].includes(courtMode)) throw new Error("Choose a road layout.");
  if (yard && !["logistics", "port", "utilities", "workshop"].includes(yardProgram)) throw new Error("Choose a yard use.");
  const dimensions = metricKit === "stoa" ? stoaMetricKit : undefined;
  const gates = circulation === "open" ? [] : entrances;
  if (circulation === "crossing" && (!gates?.length || !(pathWidth >= 2 && pathWidth <= 12)))
    throw Error("Choose entrances and a path width of 2–12 m.");
  if (centerline && gates.length !== 2) throw Error("An authored road needs two entrances.");
  const network = plaza && gates.length && gates.length !== 2 ? gardenNetwork(boundary, gates, pathWidth) : undefined;
  const route = gates.length && !network ? crossing(boundary, gates, pathWidth, preset.routeRole, plaza, dimensions, roadShape, centerline) : null;
  if (yard && route) route.treatment.surface = "asphalt";
  const random = randomFrom(seed);
  const tones = pavingToneVariation(plaza, random);
  const line = route && polyline(route.centerline);
  const court = yard && line && courtMode !== "none" ? fitTruckCourt(boundary, line, pathWidth, courtMode, density) : null;
  if (court && route) {
    route.court = court.region.id;
  }
  if (yard && route) route.treatment.workingApron = yardProgram !== "logistics" || court?.region.role === "offloading-apron";
  let composition: {regions: Region[]; props: PlazaProp[]; markings?: Marking[]} | undefined;
  let style = gardenStyle;
  if (plaza && style === "auto") {
    const { width, height } = bounds(boundary);
    const compact = Math.min(width, height) < 15 || area(boundary) < 360 ||
      hasSideRooms(edges(boundary)) || route && hasBridgeLanding(route.treatment);
    style = compact ? "promenade" : (["grove", "lawn", "islands", "mosaic", "promenade"] as const)[seed % 5];
  }
  if (plaza && style !== "auto" && style !== "promenade" && density !== "none") {
    // Preserve the requested walking width through a bend. Wide flanking
    // bands belong to the edge-garden promenade only.
    if (route?.treatment.bandLayout === "longitudinal") route.treatment.decoratedWidth = pathWidth;
    const radius = route ? Math.max(route.width, route.treatment.decoratedWidth ?? 0) / 2 : 0;
    const garden = composeGardenBlocks(boundary, line, radius, style, density, random, dimensions, network?.path);
    if (garden.regions.length) composition = garden;
    else style = "promenade";
  }
  if (!composition) {
    if (!route || !line) composition = composeOpenArea(boundary, plaza, density, random, dimensions);
    else {
      if (density === "none") throw Error("A crossing needs a furnishing density.");
      composition = plaza ? composePlaza(boundary, line, pathWidth, density, random, route.treatment, dimensions)
        : composeYard(boundary, line, pathWidth, density, random, dimensions, yardProgram, court);
    }
  }
  if (network) {
    const clear = (shape: Point[]) => !overlaps(shape, network.path.polygon);
    composition.regions = composition.regions.filter(r => clear(r.polygon));
    const owners = new Set(["ground", ...composition.regions.map(r => r.id)]);
    composition.props = composition.props.filter(prop => owners.has(prop.region) && clear(prop.footprint));
    composition.regions.unshift(network.path);
  }
  const {regions, props, markings = []} = composition;
  if (!network && (!plaza || style === "promenade")) composePlots({ shape: plotShape, boundary, route, regions, props, plaza, density, random,
    wallPaving: surfaceMaterial === "quay-stripe", metricKit: dimensions });
  const pattern = sitePaving(boundary, route, { plaza, tones, dimensions, floorPattern, surfaceMaterial,
    yardProgram: yard ? yardProgram : undefined, regions, props, pavingFrame });
  const ground = { id: "ground", role: "paving", polygon: boundary, pattern };
  const bays = regions.filter(region => region.role === "service-bay");
  const apronOpenings = bays.flatMap(bay => bay.roadShoulder ? [bay.roadShoulder.approach] : []);
  if (route && apronOpenings.length) route.treatment.apronOpenings = apronOpenings;
  for (const bay of bays) {
    if (bay.workPad) markings.push(...apronHatching(bay, bays.filter(other => other !== bay).map(other => other.polygon)));
  }
  const decals = plaza ? undefined : yardDecals(boundary, regions, props, markings, pattern, line, pathWidth, yardProgram);
  if (court && decals) decals.push(...court.decals);
  return {
    version: 1,
    frame: { unit: "meter", up: "Z", origin: "lower-left of site bounds", rotation: "counterclockwise from +X" },
    theme, seed, parameters: { longestSide, density, circulation, floorPattern, surfaceMaterial, plotShape,
      ...(gates.length ? { pathWidth } : {}), ...(route && { roadShape }), ...(dimensions && { metricKit }), ...(yard && { yardProgram, courtMode }),
      ...(plaza && { gardenStyle: style }) },
    boundary, entrances: gates.map((position, i) => ({ id: entranceLabel(i), position })),
    perimeter: gates.length ? siteEdging(boundary, gates, pathWidth, [], route?.surveyCenterline && route.centerline) : null,
    ...(network && { walks: network.walks }),
    route, regions: [ground, ...regions], markings, props, ...(decals && { decals }),
  };
}
