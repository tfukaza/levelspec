import type { Point } from "../../compiler/tools/plaza-generator/geometry.ts";
import { splitParcelRoad } from "../../compiler/tools/plaza-generator/parcel-road.ts";
import { floorParcelManifest } from "./floor-parcels.ts";
import { fitFreightRoad } from "./floor-road.ts";
import { readFloorSurvey } from "./floor-survey.ts";

const survey = readFloorSurvey();
const { parcels } = floorParcelManifest(survey);
const groundFloors = parcels.filter(p => p.level !== "upper");
const plazaParcels = groundFloors.filter(p => p.id !== "west-court");
const outdoor = plazaParcels.filter(p => p.id !== "lower-hall-and-passages");
const street = survey.levels.find(l => l.id === "street")!;
const samples = fitFreightRoad(street).sections;
// The study tapers the asphalt along the freight alignment. Use the narrow
// through lane of the shipped kit, ending at the survey boundary on the west.
const width = 2;
const centerline = samples.filter(({ x }, i) => x >= 19.6 && i % 5 === 0).map(({ x, y }): Point => [x, y]);
function apron(sign: number) {
  // The two alternating spurs leave exactly 2 m of clearance. Hold the
  // through lane parallel at each one, with eased bends on the open apron.
  const spur = street.obstacles.find(o => o.index === (sign > 0 ? 429 : 730))!;
  const opposite = street.obstacles.find(o => o.index === (sign > 0 ? 430 : 731))!;
  const outer = Math.max(Math.abs(spur.y), Math.abs(spur.y + spur.h)) + width / 2;
  const inner = Math.min(Math.abs(opposite.y), Math.abs(opposite.y + opposite.h)) - width / 2;
  const stations = [[-31, 21.25], [-19, 21.25], [spur.x - .5, outer], [spur.x + spur.w + .5, outer],
    [-2, inner], [opposite.x + opposite.w + .5, inner], [19, 21.15]];
  const path: Point[] = [[stations[0][0], sign * stations[0][1]]];
  for (let i = 1; i < stations.length; i++) {
    const [x, y] = stations[i - 1], [end, next] = stations[i];
    const steps = y === next ? 1 : Math.ceil((end - x) * 3);
    for (let j = 1; j <= steps; j++) {
      const t = j / steps;
      path.push([x + (end - x) * t, sign * (y + (next - y) * t * t * (3 - 2 * t))]);
    }
  }
  return path;
}
centerline.unshift(...apron(1));
centerline.push(...apron(-1).reverse());
const routes = splitParcelRoad(outdoor, { centerline, width, elevation: 0, sidewalkReach: 1.45 });

export const floorBrushes = new Set(groundFloors.flatMap(p => p.sourceBrushes));
export const floorThickness = 0.05;
const points = (ring: number[][]) => ring.map(p => p.map(v => Number(v.toFixed(4))).join(" ")).join("; ");

export function plazaFloors() {
  return plazaParcels.map(({ id, placement, boundary }) => {
    const [x, y] = placement;
    const route = routes.get(id);
    const right = Math.max(...boundary.map(p => p[0]));
    const top = Math.max(...boundary.map(p => p[1]));
    // The arena's cover and circulation are surveyed. Keep additional
    // furniture off its movement surfaces, including the freight apron.
    const use = id === "lower-hall-and-passages" ? "indoor" : id.endsWith("-hall-approach") ? "pedestrian" : "plaza";
    const treatment = route
      ? `use="road" circulation="crossing" path-width="${route.width}" density="sparse"
         sidewalk-left="1.45" sidewalk-right="1.45" curb-height="0"
         gates="${points(route.gates)}" keep-clear="0 0; ${right} ${top}"
         centerline="${points(route.centerline)}"`
      : use === "indoor" ? `use="indoor" material="m-floor"`
      : `use="${use}" program="garden" density="none" paving="quay-stripe" paving-origin="${-x} ${-y}" paving-angle="0"`;
    return `  <floor id="plaza-${id}" src="@standard/plaza.prefab.json" collidable="false" thickness="${floorThickness}"
         position="${placement.join(" ")}" points="${points(boundary)}"
         ${treatment}/>`;
  });
}

