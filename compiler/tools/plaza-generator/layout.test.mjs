import assert from "node:assert/strict";
import test from "node:test";
import { renderBlueprint } from "./blueprint.mjs";
import { generateLayout } from "./layout.ts";
import { area, clearsRoute, contains, distance, edges, fitsInside, overlaps, polyline, rectangle, segmentDistance } from "./geometry.ts";
import { apronHatching } from "./apron-hatching.ts";
import { stagingRegions } from "./staging.ts";
import { fitFloorEdge } from "./floor-edge.ts";
import { fitTerracePaving } from "./aprons.ts";
import { findRoute, shapeRoute } from "./route.ts";

// A Cartesian L with a notch above y=25 and to the right of x=30.
const boundary = [[0, 0], [70, 0], [70, 25], [30, 25], [30, 55], [0, 55]];
const entrances = [[14, 55], [70, 13]];
const request = {
  boundary, entrances, theme: "stoa-plaza", seed: 17, longestSide: 70, pathWidth: 4, density: "standard",
};
const siteContains = ([x, y]) => x >= -1e-7 && y >= -1e-7 && x <= 70 + 1e-7 &&
  y <= 55 + 1e-7 && (x <= 30 + 1e-7 || y <= 25 + 1e-7);

test("one open parcel supports interior groves, diagonal courts, islands and a clear event space", () => {
  const site = {...request, boundary: [[0,0],[60,0],[60,42],[0,42]], longestSide: 60, entrances: []};
  const center = rectangle([30,21], 0, [34,22]);
  for (const gardenStyle of ["grove", "mosaic", "islands", "promenade"]) {
    const plan = generateLayout({...site, gardenStyle});
    assert.deepEqual(plan, generateLayout({...site, gardenStyle}));
    const beds = plan.regions.filter(r => r.role === "planting").map(r => r.polygon);
    if (gardenStyle === "promenade") {
      assert.ok(beds.length > 0 && beds.every(p => !overlaps(center, p)));
      assert.ok(plan.props.every(p => !overlaps(center, p.footprint)));
      continue;
    }
    assert.ok(beds.filter(p => overlaps(center, p)).length >= 3);
    for (const [index, bed] of beds.entries()) {
      for (const other of beds.slice(0,index)) {
        for (const a of edges(bed)) for (const b of edges(other)) {
          assert.ok(segmentDistance(...a, ...b) > 3, "clear paving between planted blocks");
        }
      }
    }
    const diagonals = beds.flatMap(edges).filter(([[x,y],[u,v]]) => Math.abs(x-u) > 1 && Math.abs(y-v) > 1);
    if (gardenStyle === "grove") assert.equal(diagonals.length, 0);
    if (gardenStyle === "mosaic") assert.ok(diagonals.length >= 10);
    if (gardenStyle === "islands") assert.ok(beds.some(p => p.length >= 20));
  }
});

test("a swept L walk keeps its full width with planting in both wings and a timber deck", () => {
  const plan = generateLayout({...request, gardenStyle: "mosaic"});
  const surfaces = plan.regions.slice(1);
  assert.ok(surfaces.some(r => r.role === "planting" && r.polygon.every(([,y]) => y > 25)));
  assert.ok(surfaces.some(r => r.role === "planting" && r.polygon.every(([x]) => x > 30)));
  assert.ok(surfaces.some(r => r.role === "timber-deck"));
  for (const polygon of [...surfaces.map(r => r.polygon), ...plan.props.map(p => p.footprint)]) {
    assert.ok(polygon.every(siteContains));
    assert.ok(clearsRoute(polygon, polyline(plan.route.centerline), request.pathWidth / 2));
  }
});

test("facing container rows share an aisle, while warehouse docks run perpendicular to the lane", () => {
  const site = {...request, boundary: [[0,0],[60,0],[60,42],[0,42]], longestSide: 60,
    entrances: [[0,22],[60,22]], theme: "industrial-yard", pathWidth: 6};
  const port = generateLayout({...site, yardProgram: "port"});
  const warehouse = generateLayout({...site, yardProgram: "logistics"});
  for (const plan of [port,warehouse]) {
    assert.ok(!plan.regions.some(r => ["lawn","planting","timber-deck"].includes(r.role)));
    assert.ok(!plan.props.some(p => ["tree","shrub","cafe-table"].includes(p.role)));
    assert.ok(plan.props.every(p => clearsRoute(p.footprint, polyline(plan.route.centerline), 3)));
  }
  const cargo = port.regions.filter(r => r.role === "cargo-staging");
  assert.ok(cargo.some(r => r.polygon.every(p => p[1] > 25)));
  const slots = cargo.filter(r => r.polygon.every(p => p[1] < 19));
  const rows = Map.groupBy(slots, r => Math.round(r.polygon[0][1] * 1000));
  assert.equal(rows.size, 2);
  for (const row of rows.values()) {
    assert.ok(row.length >= 3);
    const occupied = row.filter(r => port.props.some(p => p.region === r.id && p.role === "freight-container"));
    assert.ok(occupied.length > 0 && occupied.length < row.length);
  }
  const [a,b] = [...rows.values()].map(row => row.flatMap(r => r.polygon)).sort((a,b) => a[0][1] - b[0][1]);
  const low = Math.max(...a.map(p => p[1])), high = Math.min(...b.map(p => p[1]));
  assert.ok(high-low >= 3.19);
  const left = Math.min(...a.map(p => p[0])), right = Math.max(...a.map(p => p[0]));
  const aisle = [[left,low],[right,low],[right,high],[left,high]];
  assert.ok(port.props.every(p => !overlaps(p.footprint,aisle)));
  const docks = warehouse.regions.filter(r => r.role === "loading-position");
  assert.ok(docks.length >= 5);
  assert.ok(docks.every(({polygon:[a,b]}) => Math.abs(a[0]-b[0]) < .001 && Math.abs(a[1]-b[1]) > 5));
  assert.ok(docks.some(r => warehouse.props.some(p => p.region === r.id && p.role === "pallets")));
  assert.ok(docks.some(r => warehouse.props.every(p => p.region !== r.id)));
});

test("an open right-angle bend keeps tangent approaches and a smooth outer curb", () => {
  const site = [[0,0],[30,0],[30,30],[0,30]];
  const path = [[0,10],[20,10],[20,30]];
  const rounded = shapeRoute(site, path, 4);
  const arc = rounded.slice(1, -1);
  assert.ok(arc.length >= 46);
  assert.deepEqual(rounded[0], path[0]);
  assert.deepEqual(rounded.at(-1), path.at(-1));
  assert.equal(arc[0][1], 10);
  assert.equal(arc.at(-1)[0], 20);
  // The 6.8 m centreline radius gives an 8.8 m outer curb around the same center.
  const center = [13.2, 16.8];
  for (const [a, b] of edges(arc).slice(0, -1)) {
    assert.ok(Math.abs(distance(a, center) - 6.8) < 1e-8);
    const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    assert.ok((6.8 - distance(mid, center)) * 8.8 / 6.8 <= .00201);
  }
  const throat = [[0,8],[22,8],[22,30],[18,30],[18,12],[0,12]];
  assert.deepEqual(shapeRoute(throat, path, 4), path, "retain a tight turn that cannot fit a fillet");
});

test("concrete and clearance paint follow opposing bends without narrowing the freight lane", () => {
  const terminal = [[0,30],[8,30],[8,44],[74,44],[74,28],[88,28],[88,16],[74,16],[74,0],[8,0],[8,14],[0,14]];
  const options = {...request, boundary:terminal, entrances:[[62,0],[30,44]], theme:"industrial-yard",
    longestSide:88, pathWidth:6.4, seed:1, yardProgram:"logistics", surfaceMaterial:"asphalt", plotShape:"rounded"};
  const plan = generateLayout(options);
  const road = polyline(plan.route.centerline);
  const fitted = plan.regions.filter(r=>r.roadShoulder);
  assert.equal(fitted.length,2);
  let stripes = 0;
  for (const region of fitted) {
    const {polygon,workPad,surface,roadShoulder} = region;
    assert.ok(area(polygon)>area(workPad)+12);
    assert.ok(clearsRoute(polygon,road,options.pathWidth/2));
    const arc = polygon.map(p=>road.nearest(p)).filter(h=>h.distance<3.30);
    const tangents = arc.map(h=>road.at(h.along).angle);
    assert.ok(tangents.some(t=>tangents.some(u=>Math.abs(Math.sin(t-u))>0.70)),
      "the apron must follow at least 45 degrees of measured shoulder");
    assert.ok(plan.props.filter(p=>p.region===region.id).every(p=>fitsInside(p.footprint,edges(workPad),0.01)));
    assert.ok(Math.abs(Math.sin(surface.rotationRadians-Math.atan2(workPad[1][1]-workPad[0][1],workPad[1][0]-workPad[0][0])))<1e-7);
    assert.ok(roadShoulder.approach.every(p=>Math.abs(road.nearest(p).distance-3.2)<0.005));
    assert.ok(plan.route.treatment.apronOpenings.includes(roadShoulder.approach));
    for (const m of plan.markings.filter(m=>m.owner===region.id && m.role==="apron-hatch")) {
      stripes++;
      assert.ok(m.points.every(p=>contains(p,edges(polygon)) && !contains(p,edges(workPad))));
    }
  }
  assert.ok(stripes>=4);
});
const pointGap = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

test("shoulder paint ends inside the splayed boundary and leaves the equipment pad clear", () => {
  const workPad = [[0,0],[7,0],[7,4],[0,4]];
  const parcel = {id: "transfer", workPad, polygon: [[0,0],[7,0],[7,4],[2,8],[0,8]]};
  const hatch = apronHatching(parcel);
  assert.ok(hatch.length >= 3);
  for (const {points: [a,b], width} of hatch) {
    assert.ok(a[1] > 4 && b[1] > 4);
    assert.ok(contains(a,edges(parcel.polygon)) && contains(b,edges(parcel.polygon)));
    assert.ok(edges(parcel.polygon).every(([p,q]) => segmentDistance(a,b,p,q) > width/2));
  }
  assert.ok(new Set(hatch.map(({points: [a,b]}) => distance(a,b).toFixed(2))).size >= 2);
  assert.deepEqual(apronHatching({...parcel,polygon:workPad}), []);
  const nextBay = [[-3,0],[-.035,0],[-.035,8],[-3,8]];
  assert.deepEqual(apronHatching(parcel,[nextBay]), []);
});

test("truck courts share real openings with the road and reserve a clear aisle before the yard is furnished", () => {
  const terminal = [[0,14],[8,14],[8,0],[74,0],[74,16],[88,16],[88,28],[74,28],[74,44],[8,44],[8,30],[0,30]];
  for (const angle of [0, .34]) {
    const rotate = ([x,y]) => [x*Math.cos(angle)-y*Math.sin(angle), x*Math.sin(angle)+y*Math.cos(angle)];
    const ring = terminal.map(rotate);
    const gates = [[0,22],[88,22]].map(rotate);
    for (const courtMode of ["parking","offloading"]) {
      const plan = generateLayout({...request, boundary:ring, entrances:gates, theme:"industrial-yard",
        yardProgram:"port", pathWidth:6.4, longestSide:88, courtMode, plotShape:"rounded"});
      const court = plan.regions.find(r => r.id === plan.route.court);
      assert.equal(court.role, courtMode === "parking" ? "truck-parking" : "offloading-apron");
      assert.ok(fitsInside(court.polygon,edges(ring),.15));
      assert.ok(plan.regions.slice(1).every(r => r === court || !overlaps(r.polygon,court.polygon)));
      assert.ok(plan.props.every(p => !overlaps(p.footprint,court.aisle)));
      assert.ok(plan.props.filter(p => p.region !== court.id).every(p => !overlaps(p.footprint,court.polygon)));
      const truck = plan.props.find(p => p.role === "articulated-truck");
      assert.ok(truck);
      assert.ok(Math.abs(pointGap(truck.footprint[0],truck.footprint[1])-16.5) < 1e-7);
      assert.ok(court.stalls.some(s => fitsInside(truck.footprint,edges(s.polygon),.1)));
      if (courtMode === "offloading") {
        assert.equal(court.openings.length,2);
        for (const [a,b] of court.openings) {
          assert.ok(Math.abs(pointGap(a,b)-6.4)<1e-6);
          const mid = [(a[0]+b[0])/2,(a[1]+b[1])/2];
          assert.ok(polyline(gates).nearest(mid).distance<1e-6);
        }
        assert.ok(plan.props.every(p => !overlaps(p.footprint,court.handlingAisle)));
        assert.ok(plan.props.some(p => p.role === "pallets" && fitsInside(p.footprint,edges(court.workZone),.01)));
      } else {
        assert.equal(court.openings.length,1);
        assert.ok(pointGap(...court.mouth)>16.5);
        assert.ok(court.stalls.some(s => !s.occupied));
      }
    }
  }
  const narrow = generateLayout({...request,boundary:[[0,0],[60,0],[60,6],[0,6]],entrances:[[0,3],[60,3]],
    longestSide:60,pathWidth:4,theme:"industrial-yard",courtMode:"offloading"});
  assert.equal(narrow.route.court,undefined);
  assert.ok(!narrow.regions.some(r => r.openings));
});

test("the surveyed West Court admits a forklift transfer floor between its original gates", () => {
  const west = [[0,0],[12,0],[12,7],[21,7],[21,11],[12,11],[12,18],[0,18]];
  const gates = [[0,9],[21,9]];
  const options = {...request,boundary:west,entrances:gates,theme:"industrial-yard",yardProgram:"port",
    seed:1,longestSide:21,pathWidth:3.2,metricKit:"stoa"};
  const plan = generateLayout({...options,courtMode:"offloading"});
  const r = plan.regions.find(r => r.id === plan.route.court);
  assert.equal(r.serviceClass,"forklift-transfer");
  assert.ok(r.polygon.every(([x]) => x<12));
  assert.deepEqual(plan.entrances.map(g=>g.position),gates);
  assert.deepEqual(r.surface.panel,[2,2]);
  const forklift = plan.props.find(p=>p.stall && p.role==="forklift");
  assert.ok(Math.abs(pointGap(forklift.footprint[0],forklift.footprint[1])-3.35)<1e-6);
  assert.ok(plan.props.every(p=>!overlaps(p.footprint,r.aisle)));
  assert.equal(generateLayout({...options,courtMode:"parking"}).route.court,undefined);
});

function checksClearance(layout) {
  const { width, centerline } = layout.route;
  assert.deepEqual(centerline[0], entrances[0]);
  assert.deepEqual(centerline.at(-1), entrances[1]);
  assert.ok(centerline.length > 2, "a straight crossing would leave the site");
  const clearance = width / 2;
  for (let i = 1; i < centerline.length; i++) {
    const [x, y] = centerline[i - 1];
    const [dx, dy] = [centerline[i][0] - x, centerline[i][1] - y];
    const steps = Math.ceil(8 * Math.hypot(dx, dy));
    for (let step = 0; step <= steps; step++) {
      const center = [x + dx * step / steps, y + dy * step / steps];
      assert.ok(siteContains(center), "centerline leaves the site");
      for (let spoke = 0; spoke < 24; spoke++) {
        const theta = spoke * Math.PI / 12;
        const sample = [center[0] + clearance * Math.cos(theta), center[1] + clearance * Math.sin(theta)];
        assert.ok(siteContains(sample) || entrances.some((gate) => pointGap(gate, sample) <= 1.81 * clearance + 1e-7),
          "paving clips outside entrance approaches");
      }
    }
  }
  const routeGap = (point) => Math.min(...centerline.slice(1).map(([x, y], i) => {
    const [a, b] = centerline[i];
    const [dx, dy] = [x - a, y - b];
    const projection = Math.max(0, Math.min(1, ((point[0] - a) * dx + (point[1] - b) * dy) / (dx ** 2 + dy ** 2)));
    return pointGap(point, [a + projection * dx, b + projection * dy]);
  }));
  const furnishingClearance = layout.route.treatment.bandLayout === "longitudinal"
    ? Math.max(clearance, layout.route.treatment.decoratedWidth / 2) : clearance;
  for (const tree of layout.props.filter(prop => prop.role === "tree")) {
    const radius = tree.crownDiameter / 2;
    assert.ok(radius > pointGap(tree.footprint[0],tree.footprint[1]) / 2);
    assert.ok(routeGap(tree.center) > radius + furnishingClearance, "a mature crown overhangs the walking band");
    for (let i=0; i<32; i++) {
      const angle = i * Math.PI / 16;
      assert.ok(siteContains([tree.center[0]+radius*Math.cos(angle), tree.center[1]+radius*Math.sin(angle)]));
    }
  }
  const occupied = layout.props.map((prop) => ({ polygon: prop.footprint }));
  const joinable = new Set(["garden-path", "gathering-court"]);
  for (const { polygon: ring, role } of [...occupied, ...layout.regions.slice(1)]) {
    for (let edge = 0; edge < ring.length; edge++) {
      const [a, b] = [ring[edge], ring[(edge + 1) % ring.length]];
      for (let step = 0; step <= 12; step++) {
        const part = step / 12;
        const point = [a[0] * (1 - part) + b[0] * part, a[1] * (1 - part) + b[1] * part];
        assert.ok(siteContains(point));
        if (!joinable.has(role)) assert.ok(routeGap(point) > furnishingClearance, "a footprint enters the paved route or its decorative apron");
      }
    }
  }
  for (const { footprint } of layout.props) {
    for (const { footprint: other } of layout.props) {
      if (footprint === other) continue;
      const independentAxisSeparates = (ring) => ring.some(([x, y], i) => {
        const [nx, ny] = ring[(i + 1) % ring.length];
        const alongNormal = ([a, b]) => (ny - y) * a - (nx - x) * b;
        const ours = footprint.map(alongNormal);
        const theirs = other.map(alongNormal);
        return Math.max(...ours) < Math.min(...theirs) || Math.max(...theirs) < Math.min(...ours);
      });
      assert.ok(independentAxisSeparates(footprint) || independentAxisSeparates(other), "prop footprints overlap");
    }
  }
}

test("both themes route around a concave corner and generate distinct clear layouts", () => {
  const plaza = generateLayout({...request, gardenStyle: "promenade"});
  const yard = generateLayout({ ...request, theme: "industrial-yard", pathWidth: 6 });
  assert.equal(plaza.version, 1);
  assert.equal(plaza.frame.unit, "meter");
  assert.ok(plaza.props.some(({ role }) => role === "bench"));
  assert.ok(yard.props.some(({ role }) => role === "forklift"));
  assert.ok(yard.markings.some(({ role }) => role === "crosswalk"));
  assert.ok(yard.markings.every(({ role }) => role !== "direction-arrow"));
  assert.equal(plaza.route.treatment.kind, "promenade");
  assert.equal(yard.route.treatment.kind, "lane");
  for (const { route: { centerline } } of [plaza, yard]) {
    assert.equal(centerline[1][0], entrances[0][0], "the entry faces inward perpendicular to its edge");
    assert.equal(centerline.at(-2)[1], entrances[1][1], "the exit meets the other edge squarely");
    assert.ok(centerline.length > 4, "the right-angle turn has a checked fillet");
  }
  const elbowSamples = plaza.route.centerline.slice(1, -1);
  const arcCenter = [elbowSamples.at(-1)[0], elbowSamples[0][1]];
  const radius = pointGap(arcCenter, elbowSamples[0]);
  assert.ok(radius > plaza.route.treatment.decoratedWidth, "the promenade bend leaves room for an inside garden curve");
  assert.ok(elbowSamples.every(point => Math.abs(pointGap(point, arcCenter) - radius) < 1e-6),
    "the L-shaped promenade uses a tangent, constant-radius turn");
  const gardenCenters = plaza.regions.filter(r => r.role === "planting").map(({polygon}) => {
    // In this orthogonal fixture the sampled arc meets a horizontal at one end
    // and a vertical at the other, which fixes its center without fitting data.
    const sweep = polygon.flatMap((a,i) => {
      const b = polygon[(i+1)%polygon.length];
      return Math.abs(a[0]-b[0]) > .001 && Math.abs(a[1]-b[1]) > .001 ? [[a,b]] : [];
    });
    assert.ok(sweep.length >= 6, "garden turn must have a continuous sampled sweep");
    const a = sweep[0][0], b = sweep.at(-1)[1];
    const center = [a[0],b[1]];
    const gardenRadius = pointGap(a,center);
    for (const [p,q] of sweep) {
      assert.ok(Math.abs(pointGap(q,center)-gardenRadius)<1e-6);
      assert.ok(Math.abs(pointGap(p,center)-gardenRadius)<1e-6);
    }
    assert.ok(pointGap(center,arcCenter)>2,"garden frontage has its own tangent points");
    return center;
  });
  assert.ok(pointGap(gardenCenters[0],gardenCenters[1])>4);
  const tables = plaza.props.filter(({role})=>role==="cafe-table");
  assert.ok(tables.length >= 5,"the widened interior supports more than a single café group");
  assert.ok(tables.every(({center})=>center[0]>14 && center[1]>13));
  checksClearance(plaza);
  checksClearance(yard);
});

test("offset entrances on opposed sides use an aligned dogleg without directional arrows", () => {
  const rectangle = [[0, 0], [60, 0], [60, 42], [0, 42]];
  const gates = [[0, 12], [60, 29]];
  const yard = generateLayout({ ...request, boundary: rectangle, entrances: gates, longestSide: 60,
    theme: "industrial-yard", pathWidth: 6 });
  const { centerline } = yard.route;
  assert.equal(centerline[1][1], 12);
  assert.equal(centerline.at(-2)[1], 29);
  assert.ok(centerline.every(([x, y]) => x >= 0 && x <= 60 && y >= 12 && y <= 29));
  assert.ok(yard.markings.every(({ role }) => role !== "direction-arrow"));
});

test("a broad plaza frames a connected court with perimeter gardens and small props", () => {
  const rectangle = [[0, 0], [60, 0], [60, 42], [0, 42]];
  const plan = generateLayout({ ...request, gardenStyle: "promenade", boundary: rectangle, entrances: [[0, 21], [60, 21]], longestSide: 60 });
  const court = plan.regions.find(({ role }) => role === "gathering-court");
  assert.ok(court && court.polygon.some(([, y]) => Math.abs(y - 21) < 2));
  assert.ok(plan.regions.filter(({ form }) => form === "corner").length >= 3);
  const rooms = plan.regions.filter(({ role }) => role === "seating-terrace");
  const links = plan.regions.filter(({ role }) => role === "garden-path");
  assert.ok(rooms.length >= 2);
  assert.equal(links.length, rooms.length);
  for (const link of links) {
    assert.ok(rooms.some(room => room.id === link.serves && overlaps(room.polygon, link.polygon)));
    const mouth = link.polygon.filter(([,y]) => Math.abs(y-21) < .001);
    assert.ok(mouth.length === 2 && distance(...mouth) >= 1.4);
    assert.ok(plan.props.every(p => !overlaps(p.footprint,link.polygon)));
  }
  assert.ok(rooms.some(({ polygon }) => polygon.every(([, y]) => y > 21)));
  assert.ok(rooms.some(({ polygon }) => polygon.every(([, y]) => y < 21)));
  for (const role of ["shrub", "bench", "litter-bin", "path-light"]) {
    assert.ok(plan.props.some((prop) => prop.role === role), `missing ${role}`);
  }
  for (const prop of plan.props.filter(({ role }) => role === "shrub")) {
    assert.equal(plan.regions.find(({ id }) => id === prop.region).role, "planting");
  }
  const courtTables = plan.props.filter(({ role, region }) => role === "cafe-table" && region === court.id);
  assert.ok(courtTables.length >= 2);
  assert.ok(courtTables.some((p, i) => courtTables.some((q, j) => i !== j && Math.abs(p.center[1] - q.center[1]) < 1e-6)),
    "a pair shares the court axis");
  assert.ok(plan.props.some(p => p.role === "bike-rack" && (p.center[1]-21)*(courtTables[0].center[1]-21) < 0));
  assert.ok(plan.props.filter(({ role }) => role === "bench")
    .every(({ rotationRadians }) => Math.abs(Math.sin(rotationRadians * 2)) < 1e-6));
});

test("a seed reproduces the full plan and shuffling changes placement", () => {
  const first = generateLayout(request);
  assert.equal(JSON.stringify(first), JSON.stringify(generateLayout(request)));
  const otherSeed = generateLayout({ ...request, seed: 37 });
  assert.deepEqual(first.route, otherSeed.route);
  assert.notDeepEqual(first.props, otherSeed.props);
});

test("the requested route cannot pass a four-meter throat at twelve meters wide", () => {
  const narrow = [[0, 0], [12, 0], [12, 7], [21, 7], [21, 11], [12, 11], [12, 18], [0, 18]];
  const options = { ...request, boundary: narrow, entrances: [[0, 9], [21, 9]], longestSide: 21 };
  assert.throws(() => generateLayout({ ...options, pathWidth: 12 }), /Could not find a clear route/);
  const plan = generateLayout({ ...options, pathWidth: 3.2 });
  assert.deepEqual(plan.route.centerline, options.entrances);
  const shoulders = plan.regions.filter(({ form }) => form === "groundcover");
  assert.equal(shoulders.length, 2);
  assert.ok(shoulders.every(({ polygon }) => polygon.every(([x]) => x >= 12)));
  assert.ok(shoulders.some(({ polygon }) => polygon.every(([, y]) => y > 10.6)));
  assert.ok(shoulders.some(({ polygon }) => polygon.every(([, y]) => y < 7.4)));
  const sections = runs => runs.flatMap(run => run.slice(1).map((p,i) => [run[i],p]));
  const walls = sections(plan.perimeter.runs);
  for (const bed of plan.regions.filter(r => r.role === "planting")) {
    const curbs = sections(bed.curb.runs.map(run => run.map(i => bed.polygon[i])));
    for (const plant of plan.props.filter(p => p.region === bed.id)) {
      for (const [a,b] of edges(plant.footprint)) {
        assert.ok(curbs.every(([c,d]) => segmentDistance(a,b,c,d) >= bed.curb.width - 1e-6));
        assert.ok(walls.every(([c,d]) => segmentDistance(a,b,c,d) >= plan.perimeter.width - 1e-6));
      }
    }
  }
});

test("a bridge leaves planted flanks on both halves of the receiving terrace", () => {
  const terrace = [[16, 24], [24, 24], [24, 0], [16, 0], [16, 10.5], [0, 10.5], [0, 13.5], [16, 13.5]];
  const plan = generateLayout({ ...request, boundary: terrace, entrances: [[0, 12], [20, 24]], longestSide: 24, pathWidth: 2.4 });
  const planting = plan.regions.filter(({ role }) => role === "planting");
  const ends = planting.flatMap(({ polygon }) => polygon.map((p, i) => [p, polygon[(i + 1) % polygon.length]]));
  for (const edgeY of [10.5, 13.5]) {
    assert.ok(ends.some(([[x1, y1], [x2, y2]]) => Math.max(x1, x2) < 18 && Math.min(x1, x2) > 15.9 &&
      Math.abs(y1 - edgeY) < .7 && Math.abs(y1 - y2) < 1e-6 && Math.abs(x2 - x1) > .85),
      "each bridge shoulder ends with a flat return wide enough to avoid a pointed tip");
  }
  for (const y of [5, 19]) {
    // A horizontal section through the terrace should encounter a bed on each
    // side, with a continuous clear opening through the middle.
    const xs = planting.flatMap(({ polygon }) => polygon.flatMap(([x1, y1], i) => {
      const [x2, y2] = polygon[(i + 1) % polygon.length];
      return (y1 > y) !== (y2 > y) ? [x1 + (y - y1) / (y2 - y1) * (x2 - x1)] : [];
    })).sort((a, b) => a - b);
    assert.equal(xs.length, 4);
    assert.ok(xs[0] < 17 && xs[1] < 19 && xs[2] > 21 && xs[3] > 23);
  }
});

test("nearby entrances on the same edge lead into the site before connecting", () => {
  const rectangle = [[0, 0], [60, 0], [60, 42], [0, 42]];
  const gates = [[10, 0], [15, 0]];
  const options = { ...request, boundary: rectangle, entrances: gates, longestSide: 60 };
  const { centerline } = generateLayout(options).route;
  assert.deepEqual(centerline[0], gates[0]);
  assert.deepEqual(centerline.at(-1), gates[1]);
  assert.equal(centerline[1][0], 10, "the approach is perpendicular to the gate");
  assert.equal(centerline.at(-2)[0], 15, "the approach is perpendicular to the other gate");
  assert.ok(centerline.slice(1, -1).some(([, y]) => y >= 2), "route must reach a full-width interior point");
});

test("aligned portals connect different edges through exact-width staggered passages", () => {
  const site = [[0, 0], [8, 0], [8, 2], [18, 2], [18, 0], [25, 0], [25, 13], [38, 13],
    [38, 7], [48, 7], [48, 18], [38, 18], [38, 16], [25, 16], [25, 18], [18, 18],
    [18, 5], [8, 5], [8, 10], [0, 10]];
  const gates = [[0, 7], [43, 18]];
  const path = findRoute(site, gates, 3);
  assert.ok(path, "a three-metre route fits only along the exact center of each throat");
  const centerline = shapeRoute(site, path, 3, true);
  assert.equal(centerline[1][1], 7);
  assert.equal(centerline.at(-2)[0], 43);
  for (const [x, y] of [[13, 3.5], [31, 14.5]]) {
    const crossing = centerline.slice(1).flatMap((b, i) => {
      const a = centerline[i];
      if ((a[0] < x) === (b[0] < x)) return [];
      return [a[1] + (x - a[0]) * (b[1] - a[1]) / (b[0] - a[0])];
    });
    assert.deepEqual(crossing, [y]);
  }
});

test("slab courses and threshold panels stay registered when a court moves and rotates", () => {
  const theta = .59;
  const move = ([x, y]) => [37 + x * Math.cos(theta) - y * Math.sin(theta),
    -8 + x * Math.sin(theta) + y * Math.cos(theta)];
  const site = [[0, 0], [60, 0], [60, 42], [0, 42]];
  const gates = [[0, 20], [60, 20]];
  const make = (boundary, entrances) => generateLayout({ ...request, boundary, entrances, pathWidth: 4.8, longestSide: 60 });
  const original = make(site, gates);
  const rotated = make(site.map(move), gates.map(move));
  const a = original.regions[0].pattern;
  const b = rotated.regions[0].pattern;
  assert.ok(pointGap(move(a.origin), b.origin) < 1e-6);
  assert.ok(pointGap(a.panel, b.panel) < 1e-6);
  assert.ok(Math.abs(Math.cos(b.rotationRadians - a.rotationRadians - theta) - 1) < 1e-8);
  assert.ok(Math.abs(60 / a.panel[0] - Math.round(60 / a.panel[0])) < 1e-7,
    "whole panels between opposing parallel curbs");
  const { thresholdLength, jointSpacing, stripeCount } = original.route.treatment;
  assert.ok(Math.abs(thresholdLength * 2 + jointSpacing * stripeCount - 60) < 1e-7);
  assert.equal(stripeCount % 2, 1, "a matching band at each threshold");
});

test("Stoa map slices share fixed slab, joint and furniture dimensions", () => {
  const studies = [
    {
      boundary: [[0, 0], [12, 0], [12, 7], [21, 7], [21, 11], [12, 11], [12, 18], [0, 18]],
      entrances: [[0, 9], [21, 9]], longestSide: 21, pathWidth: 3.2,
    },
    {
      boundary: [[0, 0], [12, 0], [12, 40], [0, 40]],
      entrances: [[6, 0], [6, 40]], longestSide: 40, pathWidth: 3.4,
    },
    {
      boundary: [[16, 24], [24, 24], [24, 0], [16, 0], [16, 10.5], [0, 10.5], [0, 13.5], [16, 13.5]],
      entrances: [[0, 12], [20, 24]], longestSide: 24, pathWidth: 2.4,
    },
  ];
  function checkFootprints(plan, role, dimensions) {
    const props = plan.props.filter((prop) => prop.role === role);
    for (const { footprint: [a, b, c] } of props) {
      assert.ok(pointGap([pointGap(a, b), pointGap(b, c)], dimensions) < 1e-8, role);
    }
    return props.length;
  }
  let tables = 0;
  let pallets = 0;
  let footways = 0;
  for (const study of studies) {
    const options = { ...request, ...study, seed: 1, metricKit: "stoa" };
    const plaza = generateLayout(options);
    const yard = generateLayout({ ...options, theme: "industrial-yard" });
    assert.equal(plaza.parameters.metricKit, "stoa");
    assert.deepEqual(plaza.regions[0].pattern.panel, [2, 1]);
    assert.deepEqual(yard.regions[0].pattern.panel, [2, 2]);
    assert.ok(checkFootprints(plaza, "bench", [2.4, 0.62]) > 0);
    checkFootprints(yard, "bench", [2.4, 0.62]);
    tables += checkFootprints(plaza, "cafe-table", [1.95, 1.95]);
    pallets += checkFootprints(yard, "pallets", [2.05, 1.18]);
    for (const { pattern } of yard.regions.filter((region) => region.role === "staff-walk")) {
      assert.deepEqual(pattern.panel, [1.4, 0.7]);
      footways++;
    }
    const treatment = plaza.route.treatment;
    if (treatment.bandLayout === "bridge-landing") {
      assert.equal(treatment.bridgeJointSpacing, 2);
      assert.equal(treatment.landingJointSpacing, 0.6);
      assert.equal(treatment.thresholdLength / treatment.stripeCount, 0.6);
    } else {
      assert.equal(treatment.jointSpacing, 0.6);
    }
  }
  assert.ok(tables > 0 && pallets > 0 && footways > 0);
});

test("compound Stoa footprints furnish their side rooms without blocking access", () => {
  const studies = [
    {
      boundary: [[0,22],[62,22],[62,11],[41,11],[41,0],[21,0],[21,11],[12,11],[12,9],[15,9],[15,5],[12,5],[12,4],[0,4]],
      entrances: [[6,4],[31,0]], longestSide: 62, pathWidth: 3,
      inSideRoom: ([x, y]) => x > 41 && y > 11,
    },
    {
      boundary: [[0,14],[3,14],[3,21],[17,21],[17,13.5],[33,13.5],[33,24],[41,24],[41,0],
        [33,0],[33,10.5],[17,10.5],[17,3],[3,3],[3,10],[0,10]],
      entrances: [[7.375,21],[39,24]], longestSide: 41, pathWidth: 2.4,
      inSideRoom: ([x, y]) => x > 3 && x < 17 && y > 3 && y < 21,
    },
  ];
  const disjointRectangles = (a, b) => [...edges(a), ...edges(b)].some(([[x, y], [u, v]]) => {
    const projection = ([s, t]) => (v - y) * s - (u - x) * t;
    const left = a.map(projection), right = b.map(projection);
    return Math.max(...left) < Math.min(...right) || Math.max(...right) < Math.min(...left);
  });
  for (const { inSideRoom, ...study } of studies) {
    const options = { ...request, ...study, seed: 1, metricKit: "stoa" };
    const plan = generateLayout(options);
    const apron = plan.regions.find(({ form }) => form === "satellite");
    assert.ok(apron, "place a terrace in the otherwise unfurnished side room");
    const tables = plan.props.filter(({ region }) => region === apron.id);
    assert.equal(tables.length, 3);
    for (const { role, center, footprint: [a, b, c] } of tables) {
      assert.equal(role, "cafe-table");
      assert.ok(inSideRoom(center));
      assert.ok(pointGap([pointGap(a, b), pointGap(b, c)], [1.95, 1.95]) < 1e-8);
    }
    const access = plan.regions.find(({ serves }) => serves === apron.id);
    assert.equal(access?.role, "garden-path");
    assert.ok(!disjointRectangles(apron.polygon, access.polygon));
    assert.ok(plan.props.every(({ footprint }) => disjointRectangles(footprint, access.polygon)));
    const [, a, b] = access.polygon;
    const arrival = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const route = plan.route.centerline;
    assert.ok(route.slice(1).some((point, i) => segmentDistance(arrival, arrival, route[i], point) < 1e-7));
    assert.ok(!generateLayout({ ...options, density: "sparse" }).regions.some(({ form }) => form === "satellite"));
  }
});

test("open Stoa hall keeps the common floor clear for both themes without entrances or a path width", () => {
  const boundary = [[0, 11], [12, 11], [12, 18], [30, 18], [30, 11], [38, 11],
    [38, 7], [30, 7], [30, 0], [12, 0], [12, 7], [0, 7]];
  const center = [[14.1, 2.1], [27.9, 2.1], [27.9, 15.9], [14.1, 15.9]];
  const clearConnectors = [
    [[0, 7], [12, 7], [12, 11], [0, 11]],
    [[30, 7], [38, 7], [38, 11], [30, 11]],
  ];
  for (const [theme, role, panel] of [
    ["stoa-plaza", "bench", [2, 1]],
    ["industrial-yard", "utility-cabinet", [2, 2]],
  ]) {
    const options = { boundary, longestSide: 38, density: "standard", seed: 1, theme,
      metricKit: "stoa", circulation: "open" };
    const layout = generateLayout(options);
    assert.deepEqual(generateLayout({ ...options, pathWidth: 12, entrances: [[0, 9], [38, 9]] }), layout);
    assert.equal(layout.parameters.circulation, "open");
    assert.ok(!Object.hasOwn(layout.parameters, "pathWidth"));
    assert.equal(layout.route, null);
    assert.equal(layout.perimeter, null);
    assert.deepEqual(layout.entrances, []);
    assert.deepEqual(layout.markings, []);
    assert.deepEqual(layout.regions[0].polygon, boundary);
    assert.deepEqual(layout.regions[0].pattern.panel, panel);
    assert.ok(layout.props.some((prop) => prop.role === role));
    assert.ok(layout.regions.slice(1).every((region) => region.role === "planting"));
    const occupied = [...layout.regions.slice(1).map((region) => region.polygon), ...layout.props.map((prop) => prop.footprint)];
    for (const footprint of occupied) {
      assert.ok(fitsInside(footprint, edges(boundary), 0.17));
      assert.ok(!overlaps(footprint, center));
      assert.ok(clearConnectors.every((connector) => !overlaps(footprint, connector)));
    }
  }
});

test("mood-board floor choices repaint the same metric panels without changing the open program", () => {
  const options = { ...request, circulation: "open", entrances: [], density: "none" };
  const kinds = { auto: "staggered-saw-cut", staggered: "staggered-saw-cut", bands: "concrete-bands", concrete: "slab-grid" };
  const drawings = new Set();
  for (const [floorPattern, kind] of Object.entries(kinds)) {
    const plan = generateLayout({ ...options, floorPattern });
    const { pattern } = plan.regions[0];
    assert.equal(plan.parameters.floorPattern, floorPattern);
    assert.deepEqual(plan.entrances, []);
    assert.equal(plan.route, null);
    assert.deepEqual(plan.props, []);
    assert.deepEqual(plan.markings, []);
    assert.equal(plan.regions.length, 1);
    assert.equal(pattern.kind, kind);
    assert.deepEqual(pattern.panel, [2, 1]);
    assert.ok(pattern.origin.every(Number.isFinite));
    assert.ok(pattern.joint.width > 0 && pattern.joint.color.startsWith("#"));
    if (kind === "staggered-saw-cut") {
      assert.equal(pattern.stagger, 0.5);
      assert.equal(new Set(pattern.tones).size, 3);
      assert.equal(new Set(pattern.palette).size, 3);
    }
    const svg = renderBlueprint({ name: "Floor", boundary, entrances: [], layout: JSON.parse(JSON.stringify(plan)) });
    assert.match(svg, new RegExp(`data-floor-pattern="${kind}"`));
    for (const color of pattern.palette) assert.ok(svg.includes(`fill="${color}"`));
    drawings.add(svg);
  }
  assert.equal(drawings.size, 3);
  const furnished = { ...options, density: "standard" };
  assert.deepEqual(generateLayout({ ...furnished, floorPattern: "bands" }).props, generateLayout(furnished).props);
});

test("the port adds a flush drain to banded concrete while keeping the bare apron free of traffic records", () => {
  const portOptions = { ...request, theme: "industrial-yard", pathWidth: 6 };
  const bare = generateLayout({ ...portOptions, circulation: "open", density: "none", entrances: [] });
  const port = generateLayout({ ...portOptions, yardProgram: "port" });
  for (const plan of [bare, port]) {
    const { pattern } = plan.regions[0];
    assert.equal(pattern.kind, "concrete-bands");
    assert.equal(pattern.palette.length, 2);
    assert.deepEqual(pattern.panel, [2, 2]);
    assert.ok(pattern.insets.length > 0);
    const svg = renderBlueprint({ name: "Apron", boundary, entrances: [], layout: plan });
    assert.match(svg, /data-role="flush-drain"/);
    for (const { kind, size, center, rotationRadians, bars } of pattern.insets) {
      assert.equal(kind, "flush-drain");
      assert.deepEqual(size, plan.route ? [3.2, 0.42] : [0.84, 0.24]);
      assert.equal(bars.pitch, plan.route ? 0.13 : 0.075);
      const footprint = rectangle(center, rotationRadians, size);
      assert.ok(fitsInside(footprint, edges(boundary), 0.15));
      assert.ok(plan.regions.slice(1).every((region) => !overlaps(region.polygon, footprint)));
      assert.ok(svg.includes(bars.color));
    }
  }
  assert.deepEqual(bare.markings, []);
  assert.deepEqual(bare.props, []);
  assert.equal(bare.regions.length, 1);
  assert.equal(bare.route, null);
  assert.deepEqual(bare.entrances, []);
  assert.equal(generateLayout(portOptions).regions[0].pattern.kind, "slab-grid");
});

test("the bare 14 by 18 meter pad alternates whole courses across its long axis", () => {
  const pad = [[0, 0], [14, 0], [14, 18], [0, 18]];
  const plan = generateLayout({ ...request, boundary: pad, longestSide: 18, theme: "industrial-yard",
    circulation: "open", density: "none", metricKit: "stoa" });
  const { origin, rotationRadians, tile, tones, panel, insets } = plan.regions[0].pattern;
  assert.ok(Math.abs(Math.sin(rotationRadians)) > 0.999999, "horizontal courses repeat along Y");
  assert.deepEqual(tile, [2, 1]);
  assert.deepEqual(tones, [0, 1]);
  assert.deepEqual(panel, [2, 2]);
  assert.ok(origin.every(n => Math.abs(n / 2 - Math.round(n / 2)) < 1e-7));
  assert.deepEqual(insets.map(({ center }) => center.map(n => Math.round(n))), [[7, 4], [7, 8], [7, 12], [7, 16]]);
  assert.ok(insets.every(({ rotationRadians }) => Math.abs(Math.cos(rotationRadians)) > 0.999999));
  const plates = plan.regions[0].pattern.accessPlates;
  assert.deepEqual(plates.size, [.4, .4]);
  assert.deepEqual(plates.centers.map(([x,y]) => [Math.round(x), Math.round(y)]).sort(),
    [2,6,10,14].flatMap(y => [[4,y], [10,y]]).sort());
  const svg = renderBlueprint({name: "Cargo pad", boundary: pad, entrances: [], layout: plan});
  assert.equal(svg.match(/id="access-plate-400"/g)?.length, 1);
  assert.equal(svg.match(/href="#access-plate-400"/g)?.length, 8);
  assert.deepEqual(plan.decals, []);
});

test("paint tiles retain their size and artwork across cargo aprons; access strips clear their equipment", () => {
  const kits = [];
  for (const [length, seed] of [[36,2], [62,51]]) {
    const ring = [[0,0],[length,0],[length,24],[0,24]];
    const plan = generateLayout({...request, boundary: ring, entrances: [[0,12],[length,12]], longestSide: length,
      seed, theme: "industrial-yard", yardProgram: "port", metricKit: "stoa" });
    const svg = renderBlueprint({name: "Port", boundary: ring, entrances: [], layout: plan});
    const hatch = svg.match(/<pattern id="yard-paint-diagonal"[\s\S]*?<\/pattern>/g);
    assert.equal(hatch?.length, 1);
    assert.equal(svg.match(/id="yard-paint-corner"/g)?.length, 1);
    assert.ok(svg.match(/href="#yard-paint-corner"/g).length >= 8);
    kits.push(hatch[0]);
    const strips = plan.decals.filter(d => d.asset === "clearance-hatch");
    assert.ok(strips.length >= 2);
    for (const d of strips) {
      const footprint = rectangle(d.center,d.rotationRadians,d.size);
      const owner = plan.regions.find(r => r.id === d.owner);
      assert.ok(fitsInside(footprint,edges(owner.polygon),.02));
      assert.ok(plan.props.every(p => !overlaps(p.footprint,footprint)));
    }
    const oldPlan = structuredClone(plan);
    delete oldPlan.route.treatment.surface;
    delete oldPlan.decals;
    assert.doesNotMatch(renderBlueprint({name:"Archive", boundary:ring, entrances:[], layout:oldPlan}), /data-decal=/);
  }
  assert.equal(kits[0], kits[1]);
});

test("a staging aisle connects to the lane across open pavement and rejects a sealed room", () => {
  const site = edges([[0,0],[24,0],[24,11],[0,11]]);
  const lane = polyline([[2,0],[2,11]]);
  const barrier = {role: "service-bay", polygon: rectangle([5,5.5],0,[1,11])};
  assert.ok(stagingRegions(site, lane, 2, [], "port", "standard").length >= 1);
  assert.equal(stagingRegions(site, lane, 2, [barrier], "port", "standard").length, 0);
});

test("road shapes use distinct alignments at fixed gates and report a direct fit in an exact-width corridor", () => {
  const boundary = [[0,0],[60,0],[60,42],[0,42]], entrances = [[0,21],[60,21]];
  const routes = new Map();
  for (const roadShape of ["direct","sweep","offset"]) {
    const {route} = generateLayout({...request,boundary,entrances,theme:"industrial-yard",longestSide:60,pathWidth:4,roadShape});
    assert.equal(route.fittedStyle,roadShape);
    assert.deepEqual([route.centerline[0],route.centerline.at(-1)],entrances);
    const gap = Math.max(...route.centerline.map(p => Math.abs(p[1]-21)));
    routes.set(roadShape,gap);
    for (const [from,to] of route.centerline.slice(1).map((p,i) => [route.centerline[i],p])) {
      const dx = to[0]-from[0], dy = to[1]-from[1], length = Math.hypot(dx,dy);
      for (const sign of [-1,1]) {
        const x = (to[0]+from[0])/2 - sign * 2*dy/length, y = (to[1]+from[1])/2 + sign*2*dx/length;
        assert.ok(x>=0 && x<=60 && y>=0 && y<=42);
      }
    }
  }
  assert.equal(routes.get("direct"),0);
  assert.ok(routes.get("sweep") > 3);
  assert.ok(Math.abs(routes.get("sweep")-routes.get("offset")) > 1);
  const strip = generateLayout({...request,boundary:[[0,0],[60,0],[60,6],[0,6]],entrances:[[0,3],[60,3]],
    theme:"industrial-yard",longestSide:60,pathWidth:6,roadShape:"sweep"});
  assert.equal(strip.route.fittedStyle,"direct");
});

test("bare open ground retains its selected metric finish without a detached inset", () => {
  const boundary = [[0,0],[14,0],[14,18],[0,18]];
  const options = {...request,boundary,longestSide:18,theme:"industrial-yard",circulation:"open",density:"none"};
  for (const [surfaceMaterial, panel, repeat] of [["asphalt",[6,3],[1,1]],["clay",[2,1],[.5,.5]],
    ["granite",[2,1],[.5,.5]],["quay-stripe",[6,2],[12,4]]]) {
    for (const plotShape of ["chamfered","rounded"]) {
      const plan = generateLayout({...options,surfaceMaterial,plotShape});
      assert.equal(plan.route,null);
      assert.deepEqual(plan.props,[]);
      const {pattern} = plan.regions[0];
      assert.deepEqual(pattern.panel,panel);
      assert.deepEqual(pattern.finishRepeat,repeat);
      assert.ok(panel.every((p,i) => Number.isInteger(p*pattern.tile[i]/repeat[i])));
      const plot = plan.regions.find(r => r.role==="paved-plot");
      const svg = renderBlueprint({name: "Open floor", boundary, entrances:[], layout: JSON.parse(JSON.stringify(plan))});
      assert.equal(svg.split(`id="finish-${surfaceMaterial}"`).length,2);
      assert.ok(svg.includes(`fill="url(#finish-${surfaceMaterial})"`));
      assert.equal(plot, undefined);
      assert.doesNotMatch(svg,/data-role="paved-plot"/);
      if (surfaceMaterial === "quay-stripe") assert.match(svg,/data-role="pedestrian-forecourt"/);
    }
  }
});

test("a shaped seat landing shares a walk edge, paver datum and a clear entrance", () => {
  const options = {...request, theme:"industrial-yard", pathWidth:6, seed:1, surfaceMaterial:"asphalt",
    boundary:[[0,55],[30,55],[30,25],[70,25],[70,0],[0,0]], entrances:[[14,55],[70,13]]};
  const shapes = [];
  for (const plotShape of ["chamfered","rounded"]) {
    const plan = generateLayout({...options,plotShape});
    const landing = plan.regions.find(r => r.id === "plot-terrace");
    const walk = plan.regions.find(r => r.id === landing.serves);
    assert.equal(walk.role,"staff-walk");
    assert.deepEqual(landing.pattern,walk.pattern);
    assert.ok(edges(walk.polygon).some(([a,b]) => landing.access.every(p => segmentDistance(a,b,p,p) < 1e-6)));
    assert.ok(Math.abs(distance(...landing.access)-1.4) < 1e-7);
    assert.ok(clearsRoute(landing.polygon,polyline(plan.route.centerline),plan.route.width/2+.55));
    const item = plan.props.find(p => p.region === landing.id);
    assert.equal(item.role, "bench");
    assert.ok(fitsInside(item.footprint,edges(landing.polygon),.17));
    assert.ok(plan.props.every(p=>edges(p.footprint).every(([a,b])=>segmentDistance(...landing.access,a,b)>.01)));
    shapes.push(landing.polygon);
  }
  assert.ok(shapes[1].length > shapes[0].length);
});

test("striped quay paving follows the full splayed wall and the actual road frontage", () => {
  const boundary = [[0,24],[10,32],[47,32],[64,20],[64,0],[0,0]];
  const options = { ...request, boundary, entrances: [[0,13],[64,13]], theme: "industrial-yard",
    seed: 1, longestSide: 64, yardProgram: "port", roadShape: "sweep", surfaceMaterial: "quay-stripe" };
  for (const plotShape of ["chamfered", "rounded", "site"]) {
    const plan = generateLayout({ ...options, plotShape });
    const [ground, ...regions] = plan.regions;
    assert.equal(ground.pattern.baseMaterial, "cast-concrete");
    const fields = ground.pattern.fields;
    assert.equal(fields.length, 1);
    const field = fields[0];
    assert.equal(field.surface, "quay-stripe");
    for (const corner of boundary.slice(0,4)) assert.ok(field.polygon.some(p => pointGap(p,corner) < 1e-7));
    assert.ok(area(field.polygon) > 600 && area(field.polygon) < 630);
    assert.ok(clearsRoute(field.polygon, polyline(plan.route.centerline), plan.route.width / 2));
    assert.deepEqual(field.overlays, regions.filter(r => overlaps(r.polygon,field.polygon)).map(r => r.id));
    assert.ok(regions.filter(r => r.role === "paved-plot").every(r => r.serves));
  }
  const strip = [[0,0],[60,0],[60,6],[0,6]];
  const fullWidth = generateLayout({ ...options, boundary: strip, entrances: [[0,3],[60,3]],
    longestSide: 60, pathWidth: 6, roadShape: "direct" });
  assert.deepEqual(fullWidth.regions[0].pattern.fields, []);
  assert.equal(fullWidth.regions[0].pattern.baseMaterial, "cast-concrete");
});

test("a reentrant wall divides an open L into a whole wing and both adjacent parcels share the requested paving frame", () => {
  const options = { ...request, circulation: "open", density: "none", surfaceMaterial: "quay-stripe",
    pavingFrame: { origin: [-13.5,3.25], rotationRadians: .43 } };
  const first = generateLayout(options);
  const sharedWall = [[0,55],[30,55],[30,65],[0,65]];
  const next = generateLayout({ ...options, boundary: sharedWall });
  for (const plan of [first,next]) {
    const pattern = plan.regions[0].pattern;
    assert.deepEqual(pattern.origin,options.pavingFrame.origin);
    assert.equal(pattern.rotationRadians,options.pavingFrame.rotationRadians);
    assert.deepEqual(pattern.panel,[6,2]);
    assert.deepEqual(pattern.finishRepeat,[12,4]);
  }
  assert.deepEqual(first.regions[0].pattern.fields[0].polygon,[[0,25],[30,25],[30,55],[0,55]]);
});

test("loading bays share aligned frontage on both legs and each entrance has a crosswalk", () => {
  const plan = generateLayout({ ...request, theme: "industrial-yard", pathWidth: 6 });
  const rows = plan.regions.filter(({ role }) => role === "service-bay").map(({ polygon }) => {
    const [a, b] = polygon;
    const vertical = Math.abs(a[1] - b[1]) > Math.abs(a[0] - b[0]);
    const along = vertical ? 1 : 0;
    const coords = polygon.map(point => point[along]);
    return { vertical, face: a[1-along], low: Math.min(...coords), high: Math.max(...coords) };
  });
  for (const vertical of [true, false]) {
    const row = rows.filter(bay => bay.vertical === vertical).sort((a, b) => a.low - b.low);
    assert.ok(row.length >= 2);
    for (let i = 1; i < row.length; i++) {
      assert.ok(Math.abs(row[i].face - row[0].face) < 1e-6, "bay mouths follow one curb");
      assert.ok(Math.abs(row[i].low - row[i-1].high) < .05, "neighboring bays share a divider");
    }
  }
  for (const gate of entrances) {
    const crossing = plan.markings.filter(mark => mark.role === "crosswalk" &&
      mark.polygon.every(point => pointGap(point, gate) < 3.6));
    assert.ok(crossing.length >= 5);
  }
});

test("a compact planted corner carries a dominant crown, a companion and low planting", () => {
  const site = [[0,0], [12,0], [12,7], [21,7], [21,11], [12,11], [12,18], [0,18]];
  const plan = generateLayout({ ...request, boundary: site, seed: 1, entrances: [[0,9],[21,9]], longestSide: 21, pathWidth: 3.2 });
  const corner = plan.regions.find(r => r.form === "corner" && r.polygon.every(([x,y]) => x<6 && y>12));
  assert.ok(corner);
  const plants = plan.props.filter(p => p.region === corner.id);
  const diameters = plants.filter(p => p.role === "tree").map(p => p.crownDiameter).sort((a,b) => b-a);
  assert.ok(diameters[0] > 2 && diameters[1] > .75 && diameters[1] < diameters[0]*.85);
  assert.ok(plants.some(p => p.role === "shrub" || p.role === "ornamental-grass"));
});

test("diagonal forklift bays meet the staff terrace on a common joint and keep their working pads", () => {
  const boundary = [[0,30],[8,30],[8,44],[74,44],[74,28],[88,28],[88,16],[74,16],[74,0],[8,0],[8,14],[0,14]];
  const plan = generateLayout({...request, theme: "industrial-yard", surfaceMaterial: "asphalt", seed: 1,
    boundary, entrances: [[74,2.76],[40.42,44]], longestSide: 88, pathWidth: 6.4});
  const bays = plan.regions.filter(r => r.role === "service-bay");
  const bank = bays.filter(r => r.workPad);
  assert.equal(bank.length,3);
  const terrace = plan.regions.find(r => r.role === "staff-walk" && r.polygon.every(p => p[1] < 8));
  const endOfPaving = Math.max(...terrace.polygon.map(p => p[1]));
  const dividers = [];
  for (const bay of bank) {
    const back = edges(bay.polygon).find(([a,b]) =>
      [a,b].every(p => p[1]-endOfPaving > 0 && p[1]-endOfPaving < .12) && distance(a,b) > 3);
    assert.ok(back, "the fitted floor follows the edge of the table area for several metres");
    for (const prop of plan.props.filter(p => p.region === bay.id))
      assert.ok(fitsInside(prop.footprint,edges(bay.workPad),.01));
    const rim = plan.markings.find(m => m.owner === bay.id && m.role === "bay-edge");
    dividers.push(...rim.runs);
    assert.ok(rim.runs.every(run => run.every(p => contains(p,edges(bay.polygon)))));
  }
  assert.equal(dividers.length,4, "three adjacent stalls share two inner dividers");
  assert.ok(dividers.every(([a,b]) => distance(a,b) < 1.6), "paint stops near the working stalls");
  const gateBay = bays.find(r => r.polygon.some(p => p[1] > 38));
  assert.ok(gateBay.polygon.every(p => p[1] > 30), "a planter corner cannot pull a long pointed apron into open asphalt");
});

test("a rotated terrace extends to the measured splayed wall and keeps an unsupported corner inside its original room", () => {
  const angle = .51;
  const place = ([x,y]) => [37 + x*Math.cos(angle)-y*Math.sin(angle),-18+x*Math.sin(angle)+y*Math.cos(angle)];
  const site = edges([[0,0],[20,0],[20,8],[8,14],[0,14],[0,6],[4,6],[4,3],[0,3]].map(place));
  const core = [[10,2],[18,2],[18,5],[10,5]].map(place);
  const line = polyline([[4,1],[20,1]].map(place));
  const fit = { site, line, routeClearance:.4, obstacles:[], wallClearance:.1, reach:11 };
  const [wallA,wallB] = [[20,8],[8,14]].map(place);
  const floor = fitFloorEdge(core,2,fit);
  assert.ok(area(floor)>area(core)+44);
  assert.ok(fitsInside(floor,site,.1));
  assert.ok(edges(floor).some(([a,b])=>
    distance(a,b)>8 && [a,b].every(p=>segmentDistance(p,p,wallA,wallB)<.14)));
  assert.deepEqual(floor.slice(0,2),core.slice(0,2));
  const withShortBed = fitFloorEdge(core,2,{...fit,reach:2.7,
    obstacles:[[[16,7],[19,7],[19,7.5],[16,7.5]].map(place)]});
  assert.ok(area(withShortBed)>area(core)+1);
  const unrotate = ([x,y]) => [(x-37)*Math.cos(angle)+(y+18)*Math.sin(angle),
    -(x-37)*Math.sin(angle)+(y+18)*Math.cos(angle)];
  assert.ok(withShortBed.map(unrotate).filter(([x])=>x<14).every(([,y])=>y<=5.01));
});

test("café paving meets both legs of the same turning planter", () => {
  const core = [[5,6],[12,6],[12,11],[5,11]];
  const planter = [[0,0],[18,0],[18,3],[5,3],[4,4],[4,12],[0,12]];
  const options = {
    site: edges([[-1,-1],[19,-1],[22,2],[22,24],[-1,24]]),
    line: polyline([[0,19],[22,19]]), routeClearance: 1.5,
    obstacles: [planter], wallClearance: .1, reach: 6,
  };
  const { polygon } = fitTerracePaving(core,0,options);
  assert.ok(!overlaps(polygon,planter));
  const onFace = (target,a,b) => [a,b].every(p => segmentDistance(p,p,...target) < .1);
  for (const face of [[[5,3],[18,3]], [[4,4],[4,12]]]) {
    assert.ok(edges(polygon).some(([a,b]) => distance(a,b)>3 && onFace(face,a,b)));
  }
});
