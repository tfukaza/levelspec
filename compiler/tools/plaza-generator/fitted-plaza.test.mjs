import assert from "node:assert/strict";
import test from "node:test";
import { fitPlazaParcel } from "./fitted-plaza.ts";
import { rectangle, overlaps } from "./geometry.ts";
import { splitParcelRoad } from "./parcel-road.ts";
import { parcelWalkGates } from "./parcel-walk.ts";

const yard = {id:"east-yard",boundary:[[0,0],[48,0],[48,24],[0,24]],
  program:"industrial",seed:19,density:"standard",pathWidth:3,entrances:[[0,8],[48,8]]};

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
