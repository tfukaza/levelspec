import type { BridgeLanding, GardenContext, MetricKit, Walk } from "./garden-types.ts";
import type { Bed } from "./planting.ts";
import type { Density, PlazaProp, Region } from "./plan-types.ts";
import type { Point, Edge } from "./geometry.ts";
import { fitFloorEdge } from "./floor-edge.ts";
import {
  area,
  bounds,
  clearsRoute,
  contains,
  distance,
  edges,
  fitsInside,
  lerp,
  makeProp,
  offset,
  overlaps,
  raySpan,
  rectangle,
  segmentDistance,
  signedArea,
} from "./geometry.ts";

// Keep the seating grid and its access in the fitted core. The pavement may
// continue beyond it where a neighbouring wall, kerb or bed defines a room.
export function fitTerracePaving(core: Point[], axis: number, options: Parameters<typeof fitFloorEdge>[2], metricKit: MetricKit | undefined) {
  const angled = ([a,b]: Edge) => distance(a,b)>.45 && Math.abs(Math.sin(2*(Math.atan2(b[1]-a[1],b[0]-a[0])-axis)))>.10;
  if (!options.site.some(angled) && !options.line.segments.some(({a,b})=>angled([a,b]))) return {polygon:core};
  let floor=core;
  for(const [i,[a,b]] of edges(core).entries()) {
    if (distance(a,b)<1.2) continue;
    const proposal = fitFloorEdge(core,i,options);
    if (area(proposal)>area(floor)) floor=proposal;
  }
  if (floor===core) return {polygon:core};
  // When the first side reaches a bed that turns around the room, continue
  // the paving along its short return as well. Working from the updated ring
  // keeps the fillet and the adjoining straight run in one continuous face.
  const sides = edges(floor);
  const closeTo = (side: Edge, target: Edge[], limit: number) => target.some(edge => segmentDistance(...side, ...edge) < limit);
  const neighbours = options.obstacles.map(edges).concat([options.site]).filter(target =>
    sides.some(side => closeTo(side, target, Math.max(.14, (options.wallClearance ?? .08) + .04))));
  const firstFloor = floor;
  const shortReturn = {...options, reach: Math.min(1.8, options.reach)};
  for (const [i, side] of sides.entries()) {
    if (distance(...side)<1.2 || !side.some(point => core.includes(point))) continue;
    const mid = lerp(...side,.5);
    if (!neighbours.some(target => closeTo([mid,mid],target,shortReturn.reach))) continue;
    const proposal = fitFloorEdge(firstFloor,i,shortReturn);
    if (area(proposal)>area(floor)) floor=proposal;
  }
  return {polygon:floor,pattern:{kind:"walk-pavers",origin:core[0],rotationRadians:axis,
    panel: metricKit?.staffWalkPavers ?? [1.4,.68] as Point}};
}

function principalBend(line: Walk, width: number) {
  const result = [];
  let bestTurn = 0;
  // A circular fillet contributes a continuous run of small turn angles.
  // Compare tangents on either side to find the usable inside corner.
  for (let along = width; along < line.length - width; along += Math.max(0.5, width / 6)) {
    const before = line.at(along - width).angle,
      after = line.at(along + width).angle;
    const turn = Math.atan2(Math.sin(after - before), Math.cos(after - before));
    if (Math.abs(turn) > 0.15) {
      result.push({ along, side: Math.sign(turn), turn: Math.abs(turn) });
      bestTurn = Math.max(bestTurn, Math.abs(turn));
    }
  }
  const significant = result.filter((s) => s.turn >= bestTurn * 0.8);
  if (!significant.length) return null;
  return significant[Math.floor(significant.length / 2)];
}

// Fit a whole social group, including the space behind chairs, before placing
// any item. Candidate depth is relative to the nearest garden or parcel edge.
export function furnishAprons(site: Edge[], line: Walk, width: number, context: GardenContext, beds: Bed[], links: Region[], court: Region | null, props: PlazaProp[], density: Exclude<Density, "none">) {
  const bend = principalBend(line, width);
  const blocked = [...beds, ...links].map((r) => ({ ring: r.polygon, box: bounds(r.polygon) }));
  const gardenSides = [...site, ...beds.flatMap((b) => edges(b.polygon))];
  const courtEdges = court && edges(court.polygon);
  const size = context.metricKit?.cafeTable[0] ??
    (bend ? 1.95 : Math.min(3.15, Math.max(1.6, context.scale * 0.068)));
  const straight = !bend;
  const mixedUse = straight && context.scale >= 27;
  const anchors: number[] = [];
  const pitch = Math.max(0.75, Math.min(2.4, line.length / 22));
  for (let along = pitch; along < line.length; along += pitch) anchors.push(along);
  if (bend) anchors.unshift(bend.along);

  function pick(side: number, rack: boolean, previousGroup: PlazaProp[] | null = null) {
    const reserved = props
      .filter((p) => !["tree", "shrub", "ornamental-grass"].includes(p.role))
      .map((p) => ({ ring: p.footprint, box: bounds(p.footprint) }));
    const obstacles = [...blocked, ...reserved];
    let best = null,
      bestScore = -Infinity;
    for (const along of anchors) {
      if (previousGroup && bend && Math.abs(along - bend.along) > width * 1.9) continue;
      const { point, angle } = line.at(along);
      const axis = context.axes.reduce(
        (best, a) => (Math.abs(Math.cos(a - angle)) > Math.abs(Math.cos(best - angle)) ? a : best),
        context.axes[0] ?? angle,
      );
      const depth = raySpan(point, angle + (side * Math.PI) / 2, gardenSides) - width / 2;
      if (!Number.isFinite(depth) || depth < (rack ? 1.8 : size * 0.95)) continue;
      for (const fraction of [0.44, 0.62, 0.3, 0.77]) {
        const center = offset(point, angle, 0, side * (width / 2 + depth * fraction));
        const groupAxis = bend ? angle : axis;
        const orientation = Math.cos(groupAxis - angle) < 0 ? -side : side;
        const spacing = size * 1.3 + 0.18;
        const arrangements = rack
          ? [[[0, 0]]]
          : [
              [
                [-0.5, -0.4],
                [0.5, -0.4],
                [0, 0.54],
              ],
              [
                [-0.5, 0.4],
                [0.5, 0.4],
                [0, -0.54],
              ],
              ...(bend
                ? [
                    [
                      [-1, -0.12],
                      [0, 0.2],
                      [1, -0.12],
                    ],
                  ]
                : []),
              [
                [-0.5, 0],
                [0.5, 0],
              ],
              ...(context.metricKit ? [[[0, 0]]] : []),
            ];
        for (const arrangement of arrangements) {
          let score =
            (rack ? 0 : arrangement.length * 16) -
            Math.abs(fraction - 0.5) * 2 -
            Math.abs(along - (bend ? bend.along : line.length * (rack ? 0.33 : 0.5))) * (bend ? 0.6 : 0.08);
          if (bend && side !== bend.side) score -= 30;
          const kit = [];
          for (const [dx, dy] of arrangement) {
            const p = offset(center, groupAxis, dx * spacing, dy * spacing * orientation);
            const dimensions: Point = rack ? [3.0, 1.05] : context.metricKit?.cafeTable ?? [size, size];
            const prop = makeProp(rack ? "bike-rack" : "cafe-table", p, groupAxis, dimensions, "ground");
            const clearance = rectangle(
              p,
              groupAxis,
              [dimensions[0] + 0.38, dimensions[1] + 0.38],
            );
            if (previousGroup?.some(table => distance(table.center, p) < size + 1.65)) break;
            const box = bounds(clearance);
            const collision = obstacles.some(
              ({ ring, box: b }) =>
                b.min[0] <= box.max[0] &&
                b.max[0] >= box.min[0] &&
                b.min[1] <= box.max[1] &&
                b.max[1] >= box.min[1] &&
                overlaps(clearance, ring),
            );
            if (
              collision ||
              !fitsInside(clearance, site, 0.1) ||
              !clearsRoute(clearance, line, width / 2 + 0.27)
            )
              break;
            if (court && courtEdges && fitsInside(prop.footprint, courtEdges, 0.025)) {
              prop.region = court.id;
              if (!rack) score += 1.7;
            }
            kit.push(prop);
          }
          if (kit.length === arrangement.length && score > bestScore) {
            best = kit;
            bestScore = score;
          }
        }
      }
    }
    return { kit: best, score: bestScore };
  }

  const side = bend?.side ?? 1;
  const primary = pick(side, false);
  const alternate = straight || !primary.kit ? pick(-side, false) : { kit: null, score: -Infinity };
  const firstSide = primary.score >= alternate.score ? side : -side;
  const group = firstSide === side ? primary.kit : alternate.kit;
  if (group) props.push(...group);
  if (bend && group && density !== "sparse") {
    const companion = pick(firstSide, false, group);
    if (companion.kit) props.push(...companion.kit);
  }
  if (bend && group) {
    for (const step of [-0.48, 0.48, -0.72, 0.72, -0.26, 0.26]) {
      const at = line.at(bend.along + step * width);
      const angle = at.angle;
      const depth = raySpan(at.point, angle + (bend.side * Math.PI) / 2, gardenSides);
      if (!Number.isFinite(depth) || depth > width / 2 + 8 || depth < width / 2 + 1.5) continue;
      const dimensions = context.metricKit?.bench ?? [2.8, 0.65];
      const seat = makeProp(
        "bench",
        offset(at.point, angle, 0, bend.side * (depth - 0.77)),
        angle,
        dimensions,
        "ground",
      );
      const apr = rectangle(seat.center, angle, [dimensions[0] + 0.4, dimensions[1] + 0.47]);
      if (
        fitsInside(apr, site, 0.1) &&
        clearsRoute(apr, line, width / 2 + 0.1) &&
        [...beds, ...links].every((r) => !overlaps(apr, r.polygon)) &&
        props.every((p) => !overlaps(apr, p.footprint))
      ) {
        props.push(seat);
        break;
      }
    }
  }
  if (straight && density !== "sparse") {
    const secondary = pick(-firstSide, mixedUse);
    if (secondary.kit) props.push(...secondary.kit);
  }
}

const angleFrom = (a: Point, b: Point) => Math.atan2(b[1] - a[1], b[0] - a[0]);

export function hasSideRooms(site: Edge[]) {
  // Several reentrant corners indicate that the through-walk may bypass a wing.
  const inward = Math.sign(signedArea(site.map(([a]) => a)));
  return site.filter(([a, b], i) => {
    const [, c] = site[(i + 1) % site.length];
    return Math.sin(angleFrom(b, c) - angleFrom(a, b)) * inward < -0.32;
  }).length >= 3;
}

// A bent through-route can bypass a room altogether. Search the open ground
// rather than throwing extra furniture rays from the bend.
export function furnishSatelliteApron(site: Edge[], line: Walk, width: number, context: GardenContext, regions: Region[], props: PlazaProp[], density: Exclude<Density, "none">) {
  if (density === "sparse" || !hasSideRooms(site) || !principalBend(line, width)) return null;

  const tables = props.filter(({ role }) => role === "cafe-table");
  const furniture = props.filter(({ role }) => !["tree", "shrub", "ornamental-grass"].includes(role));
  const obstacles = regions.filter(({ role }) => role === "planting" || role === "seating-terrace").map(({ polygon }) => polygon);
  const existingFurniture = furniture.map(({ footprint }) => footprint);
  const reserved = [...obstacles, ...existingFurniture];
  const occupied = [...reserved, ...regions.filter(({ role }) => role === "garden-path").map(({ polygon }) => polygon)];
  const clearOf = (polygon: Point[], rings: Point[][]) => rings.every((ring) => !overlaps(ring, polygon));
  const [w, d] = context.metricKit?.cafeTable ?? [2.25, 2.25];
  const pitch = Math.max(0.80, context.scale / 29);
  const accessWidth = 1.5;
  const [a, b] = site.reduce((best, side) => distance(...side) > distance(...best) ? side : best);
  const dominant = angleFrom(a, b);
  const centers = [];
  const candidates = [];

  // A shifted lattice in the site frame keeps the search independent of north.
  const frame = bounds(site.map(([point]) => offset([0, 0], -dominant, point[0] - a[0], point[1] - a[1])));
  for (let y = frame.min[1] + pitch / 2; y < frame.max[1]; y += pitch) {
    for (let x = frame.min[0] + pitch / 2; x < frame.max[0]; x += pitch) {
      const center = offset(a, dominant, x, y);
      if (!contains(center, site)) continue;
      const near = line.nearest(center);
      if (near.distance < width / 2 + 3.0) continue;
      const separation = tables.length ? Math.min(...tables.map(({ center: prior }) => distance(center, prior))) : Infinity;
      if (separation < w * 2.83) continue;
      centers.push({ center, near, separation });
    }
  }

  for (const { center, near, separation } of centers) {
    for (const direction of [0, 1, 2, 3]) {
      const angle = dominant + direction * Math.PI / 2;
      for (const row of [true, false]) {
        const spacing = w + 0.95;
        const arrangement = row
          ? [[-spacing, -1], [0, -1], [spacing, -1]]
          : [[-spacing / 2, -1.7], [spacing / 2, -1.7], [0, spacing - 1.7]];
        const breadth = (row ? 2 : 1) * spacing + w + 1.0;
        const depth = row ? d + 3.25 : 3.4 + d + 0.70;
        const polygon = rectangle(center, angle, [breadth, depth]);
        if (!fitsInside(polygon, site, 0.28) || !clearsRoute(polygon, line, width / 2 + 0.45) ||
            !clearOf(polygon, occupied)) continue;
        const kit = arrangement.map(([x, y]) => makeProp("cafe-table", offset(center, angle, x, y), angle, [w, d], "satellite-seating"));
        const furnitureClearance = arrangement.map(([x, y]) =>
          rectangle(offset(center, angle, x, y), angle, [w + 0.20, d + 0.20]));
        const roomsides = edges(polygon);
        if (!furnitureClearance.every((fit) => fitsInside(fit, roomsides, 0.13))) continue;
        const edge = depth / 2 - 0.2;
        const arrivals = (row ? [[0, edge], [breadth / 2 - 0.2, edge - accessWidth / 2], [-breadth / 2 + 0.2, edge - accessWidth / 2]]
          : [[breadth / 2 - 0.2, 0.25], [-breadth / 2 + 0.2, 0.25]]).map(([x, y]) => offset(center, angle, x, y));
        const score = Math.min(near.distance, context.scale * 0.82) * 1.2 +
          Math.min(separation, context.scale * 0.95) * 0.9 + (row ? 0.4 : 0);
        candidates.push({ polygon, angle, kit, arrivals, furnitureClearance, score });
      }
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  for (const { polygon, angle, kit, arrivals, furnitureClearance } of candidates.slice(0, 32)) {
    for (const point of arrivals) {
      const near = line.nearest(point);
      const candidateStations = [0, -3, 3, -6, 6].map((delta) => near.along + delta);
      for (const station of candidateStations) {
        if (Math.min(station, line.length - station) < width * 0.95) continue;
        const { point: routePoint } = line.at(station);
        const length = distance(point, routePoint);
        if (length > Math.max(12, context.scale * 1.1)) continue;
        const join = rectangle(lerp(point, routePoint, 0.5), angleFrom(point, routePoint), [length, accessWidth]);
        if (!fitsInside(join, site, 0.13) || !clearOf(join, reserved) || !clearOf(join, furnitureClearance)) continue;
        props.push(...kit);
        return {
          apron: { id: "satellite-seating", role: "seating-terrace", form: "satellite",
            ...fitTerracePaving(polygon,angle,{site,line,routeClearance:width/2+.45,
              obstacles:occupied,wallClearance:.28,reach:Math.min(7,context.scale*.24)},context.metricKit) },
          access: { id: "satellite-access", role: "garden-path", polygon: join, serves: "satellite-seating" },
        };
      }
    }
  }
  return null;
}

export function furnishLanding(site: Edge[], line: Walk, treatment: BridgeLanding, beds: Bed[], props: PlazaProp[], bench: Point | undefined) {
  const { landing, landingWidth, bridge, bridgeWidth, thresholdLength } = treatment;
  const [start, end] = landing;
  const angle = Math.atan2(end[1] - start[1], end[0] - start[0]);
  const span = distance(start, end);
  const crossing = (bridge[0][0] - start[0]) * Math.cos(angle) + (bridge[0][1] - start[1]) * Math.sin(angle);
  for (const [from, to] of [
    [thresholdLength, crossing - bridgeWidth / 2],
    [crossing + bridgeWidth / 2, span],
  ]) {
    if (bench && to - from < bench[0] + .18) continue;
    for (const t of [0.52, 0.62, 0.4, 0.72, 0.3]) {
      const along = from + t * (to - from);
      const seats = [-1, 1].map((side) =>
        makeProp(
          "bench",
          offset(start, angle, along, side * (landingWidth / 2 + 0.55)),
          angle,
          bench ?? [Math.min(2.9, (to - from) * 0.53), 0.55],
          "ground",
        ),
      );
      if (
        seats.every(
          (seat) =>
            fitsInside(seat.footprint, site, 0.1) &&
            clearsRoute(seat.footprint, line, landingWidth / 2 + 0.08) &&
            beds.every((b) => !overlaps(seat.footprint, b.polygon)) &&
            props.every((p) => !overlaps(seat.footprint, p.footprint)),
        )
      ) {
        props.push(...seats);
        break;
      }
    }
  }
}
