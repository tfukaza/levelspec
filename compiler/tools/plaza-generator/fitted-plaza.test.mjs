import assert from "node:assert/strict";
import test from "node:test";
import { fitPlazaParcel } from "./fitted-plaza.ts";
import { area, contains, distance, edges, overlaps, project, rectangle } from "./geometry.ts";
import { splitParcelRoad } from "./parcel-road.ts";
import { parcelWalkGates } from "./parcel-walk.ts";

const yard = {id:"east-yard",boundary:[[0,0],[48,0],[48,24],[0,24]],
  program:"industrial",seed:19,density:"standard",pathWidth:3,entrances:[[0,8],[48,8]]};

test("a garden receives zero, one or multiple walks and keeps a stair recess outside the fitted floor", () => {
  const site = {...yard, program:"garden", gardenStyle:"lawn", pathWidth:4,
    boundary:[[0,0],[64,0],[64,42],[36,42],[36,23],[28,23],[28,42],[0,42]]};
  const gates = [[0,12],[64,12],[32,23],[32,0]];
  const open = fitPlazaParcel({...site, entrances:[]}).layout;
  assert.equal(open.route,null);
  assert.equal(open.perimeter,null);
  assert.equal(open.walks,undefined);
  for (const count of [1,3,4]) {
    const entrances = gates.slice(0,count);
    const {layout,aml} = fitPlazaParcel({...site,entrances});
    const path = layout.regions.find(r => r.role === "garden-path");
    assert.ok(aml.includes('id="east-yard/'+path.id+'"'));
    assert.deepEqual(layout.walks.map(p => p[0]), entrances);
    for (const walk of layout.walks) {
      assert.deepEqual(walk.at(-1),layout.walks[0].at(-1));
      for (const point of walk.slice(1)) assert.ok(contains(point,edges(path.polygon)));
      assert.ok(layout.perimeter.runs.length > 0);
      for (const run of layout.perimeter.runs) for (let i=1; i<run.length; i++) {
        assert.ok(distance(walk[0], project(walk[0],run[i-1],run[i]).point) >= 1.999);
      }
    }
    const recess = rectangle([32,32.5],0,[7.99,18.99]);
    assert.ok(layout.regions.every(r => !overlaps(recess,r.polygon)));
    assert.ok(layout.regions.some(r => r.role === "lawn"));
    assert.ok(layout.regions.some(r => r.role === "planting"));
    for (const region of layout.regions.filter(r => ["planting","lawn","timber-deck"].includes(r.role))) {
      assert.ok(edges(region.polygon).every(([a,b]) => distance(a,b) >= 1.799), "no short returns on a lawn or deck");
      const turns = edges(region.polygon).map(([a,b],i) => {
        const c = region.polygon[(i+2) % region.polygon.length];
        return Math.sign((b[0]-a[0])*(c[1]-b[1]) - (b[1]-a[1])*(c[0]-b[0]));
      });
      assert.equal(new Set(turns).size, 1, "the stair landing should not leave a protruding tab");
    }
    assert.ok(layout.props.every(p => !overlaps(path.polygon,p.footprint)));
    assert.ok(layout.regions.filter(r => r.role === "planting").every(r => !overlaps(path.polygon,r.polygon)));
  }
  assert.throws(() => fitPlazaParcel({...site,entrances:[gates[0],gates[0]]}),/distinct/);
  assert.throws(() => fitPlazaParcel({...yard,entrances:[[0,8]]}),/two entrances/);
});

test("fitting three garden arrivals retains an authored pedestrian opening", () => {
  const {layout} = fitPlazaParcel({...yard, program:"garden", gardenStyle:"grove",
    entrances:[[0,8],[48,8],[24,24]], walkGates:[[[10,0],[14,0]]]});
  assert.equal(layout.walks.length,3);
  const landing = rectangle([12,1.3],0,[4,2.6]);
  for (const run of layout.perimeter.runs) for (let i=1; i<run.length; i++) {
    assert.ok(distance([12,0], project([12,0],run[i-1],run[i]).point) >= 1.999);
  }
  assert.ok(layout.props.every(p => !overlaps(p.footprint,landing)));
  assert.ok(layout.regions.filter(r => r.role === "planting").every(r => !overlaps(r.polygon,landing)));
});

test("the common and café deck share a seam and leave the grass unfurnished", () => {
  const {layout,aml} = fitPlazaParcel({...yard,program:"garden", gardenStyle:"lawn", entrances:[]});
  const lawn = layout.regions.find(r => r.role === "lawn");
  const deck = layout.regions.find(r => r.role === "timber-deck");
  assert.ok(area(lawn.polygon) > 200);
  assert.equal(lawn.polygon.filter(a => deck.polygon.some(b => distance(a,b) < .001)).length, 2);
  assert.ok(layout.props.every(p => !overlaps(lawn.polygon,p.footprint)));
  assert.ok(layout.props.some(p => p.region === deck.id && p.role === "cafe-table"));
  assert.ok(aml.includes('id="east-yard/'+deck.id+'/pavers-'));
  assert.ok(aml.includes('<terrain id="east-yard/'+lawn.id+'"'));
});

test("an authored road keeps every surveyed waypoint, including a change of heading", () => {
  const centerline = [[0,8],[8,8],[18,14],[31,14],[40,8],[48,8]];
  const {layout,aml} = fitPlazaParcel({...yard,centerline});
  assert.deepEqual(layout.route.centerline,centerline);
  assert.ok(aml.includes('id="east-yard/route"'));
  assert.throws(()=>fitPlazaParcel({...yard,centerline:[[0,8],[30,24.1],[48,8]]}),/width/);
  assert.throws(()=>fitPlazaParcel({...yard,centerline:[[1,8],[48,8]]}),/entrances/);
});

test("reserved doorway approaches stay open in the fitted drawing and compiled placements", () => {
  const bare = fitPlazaParcel(yard).layout;
  const prop = bare.props.find(p=>p.role === "forklift" || p.role === "pallets");
  assert.ok(prop);
  const [x,y] = prop.center;
  const reserved = rectangle(prop.center,0,[4,4]);
  const settings = {...yard,keepClear:[[[x-2,y-2],[x+2,y+2]]]};
  const {layout,aml} = fitPlazaParcel(settings);
  assert.ok(layout.props.every(p=>!overlaps(p.footprint,reserved)));
  assert.ok(layout.regions.filter(r=>r.role === "planting").every(r=>!overlaps(r.polygon,reserved)));
  assert.equal(fitPlazaParcel(settings).aml,aml);
});

test("a clear garden or industrial floor accepts seed zero and retains its authored site elevation", () => {
  for (const program of ["garden","industrial"]) {
    const result = fitPlazaParcel({...yard,program,seed:0,entrances:undefined,density:"none",elevation:2.5});
    assert.equal(result.layout.route,null);
    assert.deepEqual(result.layout.props,[]);
    assert.match(result.aml, /<group id="east-yard" position="0 0 2\.5">/);
  }
  assert.throws(()=>fitPlazaParcel({...yard,boundary:[[0,0],[5,5],[0,5],[5,0]]}),/boundary/);
  assert.throws(()=>fitPlazaParcel({...yard,entrances:[[0,0],[30,10]]}),/entrances/);
});

test("adjacent fitted parcels meet at both edges of an oblique road and share reserved walk openings", () => {
  const parcels = [0,20].map((left,i) => ({id:"p"+i,placement:[0,0,0],
    boundary:[[left,0],[left+20,0],[left+20,22],[left,22]]}));
  const road = {centerline:[[0,8],[12,8],[26,14],[40,14]],width:3.2,elevation:0};
  const crossings = splitParcelRoad(parcels,road);
  const walks = parcelWalkGates(parcels,crossings);
  const seam = [];
  for (const parcel of parcels) {
    const crossing = crossings.get(parcel.id), windows = walks.get(parcel.id);
    assert.ok(windows.length >= 2);
    const walkGates = windows.flatMap((a,i)=>i%2 ? [] : [[a,windows[i+1]]]);
    const {layout,aml} = fitPlazaParcel({...yard,...parcel,entrances:crossing.gates,
      pathWidth:crossing.width,centerline:crossing.centerline,walkGates});
    assert.deepEqual(layout.route.surveyCenterline,crossing.centerline);
    assert.deepEqual([layout.route.centerline[0],layout.route.centerline.at(-1)],crossing.gates);
    for (const [i,gate] of walkGates.entries()) {
      const strip = layout.regions.find(r=>r.id === "walk-gate-"+(i+1));
      assert.deepEqual(strip.polygon.slice(0,2),gate);
      assert.ok(layout.props.every(p=>!overlaps(p.footprint,strip.polygon)));
    }
    const points = aml.match(new RegExp('<terrain id="'+parcel.id+'/route" points="([^"]+)"'))[1]
      .split("; ").map(p=>p.split(" ").map(Number));
    assert.ok(points.every(([x])=>x >= parcel.boundary[0][0] && x <= parcel.boundary[1][0]));
    const cut = points.filter(([x])=>x === 20).map(([,y])=>y);
    assert.ok(cut.length >= 2);
    seam.push([Math.min(...cut),Math.max(...cut)]);
  }
  assert.deepEqual(seam[0],seam[1]);
  const expectedWidth = road.width*Math.hypot(14,6)/14;
  assert.ok(Math.abs(seam[0][1]-seam[0][0]-expectedWidth) < .002);
});
