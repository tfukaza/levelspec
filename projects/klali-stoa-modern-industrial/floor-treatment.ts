import type { Point } from '../../compiler/tools/plaza-generator/geometry.ts';
import type { Rect, SurveyLevel } from './floor-road.ts';
import type { Apron, FreightRoad, StraightRun } from './floor-loading.ts';
type Id = (name: string) => string;
type Grid = ReturnType<typeof supportGrid>;
type Pocket = ReturnType<typeof fitPockets>[number];
import { makeProp } from '../../compiler/tools/plaza-generator/geometry.ts';
import { apronDrawing, cargoFootprints, fitAprons } from './floor-loading.ts';
import { drawProp } from '../../compiler/tools/plaza-generator/symbols.mjs';
import { floorFinishDefinitions } from '../../compiler/tools/plaza-generator/floor-finish.ts';
import { fitFreightRoad, freightOutline, freightEdges } from './floor-road.ts';

export const sharedFloorDefinitions = floorFinishDefinitions(['asphalt', 'granite', 'quay-stripe']);

const step = .5;
const side = 129;
const origin = -32;
const cells = side * side;
const shifts = [1, side, -1, -side];
const number = (v: number) => Number(v.toFixed(3));
const point = (id: number): Point => [origin + id % side * step, origin + Math.floor(id / side) * step];
const inside = (r: Rect, x: number, y: number) => x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;
const overlap = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const box = (x: number, y: number, w: number, h: number) => ({x, y, w, h});
const pad = (r: Rect, a: number) => box(r.x - a, r.y - a, r.w + 2*a, r.h + 2*a);
const rect = (r: Rect, attrs = '') => `<rect x="${number(r.x)}" y="${number(r.y)}" width="${number(r.w)}" height="${number(r.h)}" ${attrs}/>`;

// A 0.5 m lattice carries walking lines. Test an expanded cell against walls and the
// union of the floor plates, so a seam between coplanar brushes remains traversable.
function supportGrid(level: SurveyLevel) {
  const blocks = [...level.obstacles, ...level.stairs];
  const near = blocks.filter(r => level.floors.some(f => overlap(pad(f, 2), r)));
  const open = new Uint8Array(cells);
  for (let id = 0; id < cells; id++) {
    const [x, y] = point(id);
    const candidate = box(x-.35, y-.35, .7, .7);
    if (near.some(r => overlap(r, candidate))) continue;
    if ([-.35,.35].every(dx => [-.35,.35].every(dy => level.floors.some(r => inside(r,x+dx,y+dy))))) open[id] = 1;
  }
  // Distance from the edge is used only as a routing preference.
  const depth = new Uint16Array(cells);
  const queue = new Int32Array(cells);
  let end = 0;
  for (let i=0; i<cells; i++) if (!open[i]) queue[end++] = i;
  for (let read=0; read<end; read++) {
    const current = queue[read];
    for (const d of shifts) {
      const next = current + d;
      if (open[next] && !depth[next]) {
        depth[next] = depth[current]+1;
        queue[end++] = next;
      }
    }
  }
  return {open, depth, blocks:near};
}

function snap([x, y]: Point, grid: Grid) {
  let best = -1, distance = 2.51;
  for (let i = 0; i < cells; i++) {
    if (!grid.open[i]) continue;
    const [cx,cy] = point(i);
    const d = Math.hypot(cx-x, cy-y);
    if (d < distance) { best=i; distance=d; }
  }
  return best;
}

// Integer-cost Dijkstra with a heading in the search state. Bend costs keep the
// paint axes square; a distance preference keeps straight runs away from walls.
function walk(start: number, goal: number, grid: Grid, existing: Set<number>) {
  if (start < 0 || goal < 0) return [];
  const costs = new Uint32Array(cells*4).fill(0xffffffff);
  const previous = new Int32Array(cells*4).fill(-1);
  const buckets: number[][] = [[]];
  for (let h=0; h<4; h++) { costs[4*start+h]=0; buckets[0].push(4*start+h); }
  for (let cost=0; cost<buckets.length; cost++) {
    for (const state of buckets[cost] || []) {
      if (cost !== costs[state]) continue;
      const cell = state >> 2, direction = state % 4;
      if (cell === goal) {
        const route = [];
        for (let i=state; i>=0; i=previous[i]) route.push(i >> 2);
        return route.reverse();
      }
      for (let h=0; h<4; h++) {
        const next = cell + shifts[h];
        if (!grid.open[next]) continue;
        const nextState = next*4+h;
        const nextCost = cost + (existing.has(next) ? 6 : 10) + (direction===h ? 0 : 23) + Math.max(0,4-grid.depth[next])*4;
        if (nextCost >= costs[nextState]) continue;
        costs[nextState] = nextCost;
        previous[nextState] = state;
        (buckets[nextCost] ??= []).push(nextState);
      }
    }
  }
  return [];
}

function planNetwork(level: SurveyLevel, grid: Grid) {
  const anchors = new Map<string,Point>();
  const links: [string,string][] = [];
  const node = (id: string, xy: Point) => { anchors.set(id, xy); return id; };
  const link = (a: string, b: string) => links.push([a,b]);
  if (level.id === 'court') {
    node('landing',[-24.5,0]);
  } else if (level.id === 'upper') {
    node('west',[-8,0]); node('hall',[-3,0]); node('bridge',[11,0]); node('terrace',[24.5,0]);
    link('west','hall'); link('hall','bridge'); link('bridge','terrace');
    for (const s of [-1,1]) {
      node('balcony'+s,[0,s*10]); link('hall','balcony'+s);
    }
  } else {
    node('west',[-15,0]); node('hall',[-3,0]); node('east',[16,0]); node('colonnade',[25,0]);
    link('west','hall'); link('hall','east'); link('east','colonnade');
    for (const s of [-1,1]) {
      const add = (name: string,x: number,y: number) => node(name+s,[x,y*s]);
      add('approach',-2.5,12); add('quay',-3,21.5); add('dockW',-23,21.5); add('dockE',24,21.5);
      link('hall','approach'+s); link('approach'+s,'quay'+s);
      link('quay'+s,'dockW'+s); link('quay'+s,'dockE'+s);
      link('dockE'+s,'colonnade');
      add('nookW',-17.5,16); add('nookE',17.5,16);
      link('dockW'+s,'nookW'+s); link('dockE'+s,'nookE'+s);
      for (const [i,x] of [-17,-12,12,17].entries()) {
        const door = add('door'+i,x,25.75);
        const room = add('base'+i,[-24,-4,4,24][i],29);
        link(i===0 ? 'dockW'+s : i===3 ? 'dockE'+s : 'quay'+s,door);
        link(door,room);
      }
    }
  }
  // Pin each stair route just outside its surveyed run. The last half-metre
  // of ink meets the first or last tread on the actual level boundary.
  const ends = new Map<string,Point>();
  for (const stair of level.stairs) {
    const lower = stair.from === level.id;
    const end = lower ? stair.low : stair.high;
    const other = lower ? stair.high : stair.low;
    const sign = Math.sign(end[1]);
    const distance = Math.hypot(end[0]-other[0], end[1]-other[1]);
    node(stair.id,[end[0]+.5*(end[0]-other[0])/distance, end[1]+.5*(end[1]-other[1])/distance]);
    ends.set(stair.id, end);
    let dest;
    if (level.id === 'court') dest = 'landing';
    else if (level.id === 'upper') dest = end[0]<0 ? 'west' : 'terrace';
    else if (end[0]<-15) dest = sign ? 'dockW'+sign : 'west';
    else dest = end[0]<0 ? 'approach'+sign : 'dockE'+sign;
    link(dest,stair.id);
  }
  const used = new Set<number>(), missing = [], paths = [];
  const nodes = new Map([...anchors].map(([name,xy])=>{
    const index=snap(xy,grid);
    // A displaced stair approach could create a diagonal or blocked last
    // step. Require the outward half-metre sample to meet the true tread edge.
    if(ends.has(name) && (index<0 || point(index).some((v,i)=>Math.abs(v-xy[i])>.001)))return [name,-1];
    return [name,index];
  }));
  for (const [a,b] of links) {
    const path = walk(nodes.get(a)!, nodes.get(b)!, grid, used);
    if (!path.length) {missing.push([a,b]);continue;}
    for (const id of path) used.add(id);
    const coords = path.map(point);
    if (ends.has(b)) coords.push(ends.get(b)!);
    paths.push(coords);
  }
  return {paths, missing};
}

function segments(paths: Point[][]) {
  // Merge collinear half-metre edges, including common trunks used by several
  // destinations. Drawing a repeated path would accumulate dashes and joints.
  const axes = new Map<string,Point[]>();
  for (const coords of paths) for (let i=1;i<coords.length;i++) {
    const [a,b] = [coords[i-1],coords[i]];
    const vertical = a[0]===b[0];
    if (!vertical && a[1]!==b[1]) continue;
    const k = vertical?0:1, axis = vertical?'v':'h', fixed=a[k];
    const lo = Math.min(a[1-k], b[1-k]), hi = Math.max(a[1-k], b[1-k]);
    if (hi===lo) continue;
    const key = axis+fixed;
    if (!axes.has(key)) axes.set(key, []);
    axes.get(key)!.push([lo,hi]);
  }
  const result: StraightRun[]=[];
  for (const [key,runs] of axes) {
    runs.sort((a,b)=>a[0]-b[0]);
    let [lo,hi]=runs[0];
    const emit = () => result.push({axis:key[0],fixed:Number(key.slice(1)),lo,hi});
    for (const [a,b] of runs.slice(1)) {
      if (a<=hi) hi=Math.max(hi,b);
      else {emit();lo=a;hi=b;}
    }
    emit();
  }
  return result;
}
const line = ({axis,fixed,lo,hi}: StraightRun) => axis==='h' ? `M${lo} ${fixed}H${hi}` : `M${fixed} ${lo}V${hi}`;

const finishes: Record<string,[string,number,number,string]> = {
  dock: ['#c8c1b2',6,3,'#a39d8f'],
  slab: ['#cccac0',4,3,'#aaa99c'],
  hall: ['#d9d6c4',2.4,1.2,'#b6b29f'],
  sett: ['#bdc2b8',2,1,'#989e93'],
  asphalt: ['#adada5',6,6,'#93978f'],
  steel: ['#84938e',1,.5,'#546762'],
};
function definitions(id: Id) {
  const pattern = (name: string,w: number,h: number,inner: string) => `<pattern id="${id(name)}" width="${w}" height="${h}" patternUnits="userSpaceOnUse">${inner}</pattern>`;
  const patterns = Object.entries(finishes).map(([name,[fill,w,h,joint]])=>{
    if(name==='sett') return pattern(name,w,h,rect(box(0,0,w,h),`fill="${fill}"`)+rect(box(0,0,w,h),'fill="url(#finish-granite)"'));
    if(['dock','slab','hall'].includes(name)){
      // Shade whole cast panels. Adjacent source brushes share the same world origin.
      const parts=[rect(box(0,0,w*3,h*2),`fill="${fill}"`)];
      for(let row=0;row<4;row++) for(let col=-1;col<3;col++){
        const x=(col+row%2*.5)*w,y=row*h*.5;
        const tone=[.04,.12,.22,.07,.17][((col+1)*7+row*3)%5];
        parts.push(rect(box(x,y,w,h*.5),`fill="#fffdf3" fill-opacity="${tone}" stroke="${joint}" stroke-width=".034"`));
      }
      return pattern(name,w*3,h*2,parts.join(''));
    }
    const warm = rect(box(0,0,w,h),`fill="${fill}"`);
    const tone = name==='asphalt' ? '' : rect(box(w/2,h/2,w/2,h/2),'fill="#fff9dc" opacity=".055"');
    const seams = name === 'asphalt'
      ? `<path d="M0 .8l1.1 .04 .8 -.06 .5 .1" stroke="${joint}" fill="none" stroke-width=".03"/>`
      : `<path d="M0 0H${w}M0 ${h/2}H${w}M0 0V${h/2}M${w/2} ${h/2}V${h}" fill="none" stroke="${joint}" stroke-width="${name==='sett' ? '.035' : '.055'}"/>`;
    const steel = name==='steel' ? '<path d="m-.1 .03 .28 .19m.1 -.19 .28 .19m.1 -.19 .28 .19m.1 -.19 .28 .19m-.96 .08 .28 .19m.1 -.19 .28 .19m.1 -.19 .28 .19" fill="none" stroke="#b3beb1" stroke-width=".055"/>' : '';
    const grain = name==='asphalt' ? rect(box(0,0,w,h),'fill="url(#finish-asphalt)"') : '';
    return pattern(name,w,h,warm+tone+seams+steel+grain);
  });
  patterns.push(pattern('hatch',.52,.52,'<path d="M-.13 .13l.52 .52M.13 -.13l.52 .52" stroke="#d7ae62" stroke-width=".15"/>'));
  patterns.push(pattern('drain',.18,.3,'<rect width=".18" height=".3" fill="#77817a"/><path d="M.07 .04v.22" stroke="#384944" stroke-width=".07"/>'));
  patterns.push(`<g id="${id('skid-mark')}" fill="none" stroke="#efe3be" stroke-width=".055" stroke-linejoin="round"><rect x="-.6" y="-.4" width="1.2" height=".8" rx=".035"/><path d="M-.52 -.19H.52m-1.04 .38H.52M-.35 -.38v.76m.70 -.76v.76"/></g>`);
  patterns.push(`<g id="${id('arrow')}" fill="#faf7e8"><path d="M-.69 -.09H.13v-.25L.67 0 .13 .34V.09h-.82z"/></g>`);
  patterns.push(`<g id="${id('cover')}" stroke="#5a6961" stroke-width=".05"><circle r=".36" fill="#89938a"/><circle r=".28" fill="none"/><path d="M-.15 -.1h.3m-.33 .1h.36m-.33 .1h.3"/><path d="M-.29 0h.04m.5 0h.04" stroke="#d2d2b9"/></g>`);
  return patterns.join('');
}
function finish(r: SurveyLevel['floors'][number],l: string) {
  switch (r.kind) {
    case 'base':return r.y>0?'dock':'slab';
    case 'hall':case 'balcony':case 'terrace':return 'hall';
    case 'court':case 'alley':return 'sett';
    case 'bridge':case 'landing':return 'steel';
    case 'connector':case 'nook':return 'slab';
    default:return l==='street'?'slab':'dock';
  }
}

function northHallFrontage(level: SurveyLevel,id: Id) {
  const hall=level.floors.find(f=>f.kind==='hall');
  if(!hall || level.id!=='street') return null;
  const face=hall.y+hall.h;
  const court=level.floors.find(f=>f.kind==='forecourt' && f.y===face && f.x<=hall.x && f.x+f.w>=hall.x+hall.w);
  if(!court) return null;
  const stair=level.stairs.find(s=>s.low[1]===face && s.x+s.w===hall.x && s.x>=court.x);
  const walls=level.obstacles.filter(o=>['wall','column'].includes(o.kind) && o.y+o.h===face &&
    o.x>=hall.x && o.x+o.w<=hall.x+hall.w).sort((a,b)=>a.x-b.x);
  // Use the clear jamb-to-jamb opening, excluding small construction joints.
  const bays=walls.slice(1).map((next,i)=>({left:walls[i].x+walls[i].w,right:next.x}))
    .filter(b=>b.right-b.left>=1.5).sort((a,b)=>(b.right-b.left)-(a.right-a.left));
  if(!stair || !bays.length) return null;
  const door=bays[0];
  const beds=level.obstacles.filter(o=>o.kind==='planter' && o.y>=face &&
    inside(court,o.x,o.y) && inside(court,o.x+o.w,o.y+o.h)).sort((a,b)=>a.y-b.y);
  const west=beds.find(b=>b.x+b.w<=door.left && b.x>=stair.x+stair.w);
  const east=beds.find(b=>b.x>=door.right && b.x+b.w<=hall.x+hall.w);
  if(!west || !east) return null;
  const course=.5;
  // Landing and doorway returns use whole courses wide enough for a public walk.
  const landingWidth=Math.min(2,Math.floor(stair.w/course)*course);
  const doorReturn=Math.min(1.5,Math.floor((door.right-door.left)/course)*course);
  if(landingWidth<course || west.y-face<landingWidth || east.y-face<doorReturn) return null;
  const landingInside=stair.x+stair.w, landingOutside=landingInside-landingWidth;
  const planterWalk=`M${landingOutside} ${face}H${landingInside}V${west.y-landingWidth}H${west.x+west.w}V${west.y}H${landingOutside}Z`;
  const entranceWalk=`M${door.left} ${face}H${door.right}V${east.y-doorReturn}H${east.x+east.w}V${east.y}H${door.left}Z`;
  // Continue the hall's quieter stone into the stair landing and out to the two
  // planter kerbs. Both inlaid paths share course phase at the actual doorway.
  const stone=`M${stair.x} ${face}H${hall.x+hall.w}V${east.y}H${east.x}V${east.y+east.h}H${door.left}V${west.y}H${stair.x}Z`;
  const stripe=id('frontage-inlay');
  const defs=`<pattern id="${stripe}" href="#finish-quay-stripe" patternTransform="translate(${door.left} ${face}) scale(1 -1)"/>`;
  const surface=`<g data-frontage="${court.id}" mask="url(#${id('tile-margin')})"><path d="${stone}" fill="url(#${id(finish(hall,level.id))})"/><g fill="url(#${stripe})" data-finish="quay-stripe"><path data-access="${stair.id}" d="${planterWalk}"/><path data-access="${hall.id}" d="${entranceWalk}"/></g></g>`;
  return {defs,surface};
}

const seedScore = (x: number,y: number,seed: number) => {
  const n = Math.sin(x*127.1+y*311.7+seed*74.7)*43758.5453;
  return n-Math.floor(n);
};

function clearBox(r: Rect, level: SurveyLevel, grid: Grid) {
  if (grid.blocks.some(b=>overlap(b,r))) return false;
  if (level.spawns.some(p=>inside(pad(r,.7),p.x,p.y))) return false;
  const plates=level.floors.filter(f=>overlap(r,f));
  if (plates.some(f=>inside(f,r.x,r.y) && inside(f,r.x+r.w,r.y+r.h))) return true;
  // A work apron can cross a coplanar brush edge. Split into cells at the
  // touching plate boundaries to avoid including an unsupported inside corner.
  if (plates.length<2) return false;
  const cuts=(k: 'x'|'y',s: 'w'|'h')=> [...new Set([r[k],r[k]+r[s],...plates.flatMap(f=>[f[k],f[k]+f[s]])
    .filter(n=>n>r[k]&&n<r[k]+r[s])])].sort((a,b)=>a-b);
  const xx=cuts('x','w'),yy=cuts('y','h');
  for(let i=1;i<xx.length;i++) for(let j=1;j<yy.length;j++) {
    if(!plates.some(f=>inside(f,(xx[i]+xx[i-1])/2,(yy[j]+yy[j-1])/2))) return false;
  }
  return true;
}

// Fit a rectangular pocket with its full long edge on an existing straight route.
// Its mouth is open onto the aisle; preserve orthogonal transit through the junction,
// and keep both the stripes and access envelope clear of stairs, screens and spawns.
function fitPockets(lines: StraightRun[], level: SurveyLevel, grid: Grid, seed: number, road: FreightRoad | null) {
  const tries=[];
  const sizes = level.id==='street' ? [[10.5,4],[7.6,3.2],[5.4,2.5],[3.5,1.8]] : [[4.8,2.15],[3.1,1.65]];
  for (const run of lines) {
    const h = run.axis==='h';
    for (const [length,depth] of sizes) {
      for (let a=Math.ceil(run.lo+.6); a+length<=run.hi-.5; a+=1) {
        for (const sign of [-1,1]) {
          const offset = run.fixed+sign*.82;
          const b = sign>0?offset:offset-depth;
          const r = h?box(a,b,length,depth):box(b,a,depth,length);
          if (!clearBox(pad(r,.25), level, grid)) continue;
          const approach = h ? box(a+.15, Math.min(b,run.fixed), length-.3,Math.max(b+depth,run.fixed)-Math.min(b,run.fixed))
            : box(Math.min(b,run.fixed), a+.15, Math.max(b+depth,run.fixed)-Math.min(b,run.fixed), length-.3);
          if (!clearBox(approach,level,grid)) continue;
          if (lines.some(other=>{
            if (other===run) return false;
            const s = other.axis==='h'?box(other.lo,other.fixed,other.hi-other.lo,.001):box(other.fixed,other.lo,.001,other.hi-other.lo);
            return overlap(pad(r,.8),s);
          })) continue;
          const floor = level.floors.find(f=>inside(f,r.x+r.w/2,r.y+r.h/2));
          if (!floor || ['bridge','balcony','landing','connector','nook'].includes(floor.kind)) continue;
          if (level.id==='street' && ['base','lane-head','forecourt'].includes(floor.kind))continue;
          if(road?.sections.some(s=>Math.hypot(s.x-Math.max(r.x,Math.min(r.x+r.w,s.x)),s.y-Math.max(r.y,Math.min(r.y+r.h,s.y)))<s.halfWidth+.65))continue;
          if (floor.kind==='colonnade' && length>5.4) continue;
          const origin = h ? [sign>0?a:a+length,offset] : [offset,sign>0?a+length:a];
          const angle = h ? (sign>0?0:180) : (sign>0?-90:90);
          tries.push({r,length,depth,origin,angle,floor,score:length+seedScore(a,b,seed)*2});
        }
      }
    }
  }
  tries.sort((a,b)=>b.score-a.score);
  const fitted: typeof tries=[];
  for (const bay of tries) {
    if (fitted.some(p=>overlap(pad(p.r,2.2),bay.r))) continue;
    if (fitted.filter(p=>p.floor===bay.floor).length>=2) continue;
    fitted.push(bay);
  }
  return fitted;
}
function pocketDrawing(p: Pocket,index: number,id: Id) {
  const [x,y]=p.origin, w=p.length,h=p.depth;
  const pi='#e5ddae';
  const bays = w>=7 ? 3 : w>=4.5 ? 2 : 1;
  const pitch=(w-.62)/bays;
  const details=[];
  for (let i=0;i<bays;i++) {
    const left=.3+i*pitch,right=left+pitch;
    const s=.4;
    const top=h-.46;
    details.push(`<path d="M${left+s} .26H${left}v${s}M${right-s-.08} .26h${s}v${s}M${left} ${top-s}v${s}h${s}M${right-s-.08} ${top}h${s}v-${s}" stroke="${pi}" stroke-width=".09" fill="none"/>`);
  }
  const textTurn=p.angle===180?180:p.angle===-90?180:0;
  return `<g transform="translate(${x} ${y}) rotate(${p.angle})">
    ${rect(box(0,0,w,h),`fill="url(#${id('steel')})"`)}
    <path d="M0 0V${h}H${w}V0" fill="none" stroke="#4e5951" stroke-width=".075"/>
    ${rect(box(.05,h-.34,w-.10,.29),`fill="url(#${id('hatch')})"`)}
    ${details.join('')}
    <g transform="translate(${w/2} ${h/2}) rotate(${textTurn}) scale(1 -1)" text-anchor="middle" font-family="monospace" font-size=".38" font-weight="bold" fill="#484e46"><text>SV ${String(index+1).padStart(2,'0')}</text></g>
  </g>`;
}


function yardEquipment(aprons: Apron[],id: Id) {
  const inventory=aprons.flatMap(a=>a.cargo.map(c=>c.role));
  const defs=[...new Set(inventory)].map(role=>
    `<g id="${id('equipment-'+role)}">${drawProp({...makeProp(role,[0,0],0,cargoFootprints[role],'stoa'),finish:'teal'})}</g>`).join('');
  return {inventory,defs};
}

function serviceCovers(level: SurveyLevel,grid: Grid,lines: StraightRun[],pockets: {r: Rect}[],seed: number,id: Id,road: FreightRoad | null) {
  const drawn: string[]=[], taken: {x: number; y: number}[]=[];
  for (const f of level.floors) {
    if (Math.min(f.w,f.h)<2.5) continue;
    const candidates=[];
    for (let x=Math.ceil(f.x+.7);x<f.x+f.w-.6;x+=2) for(let y=Math.ceil(f.y+.7);y<f.y+f.h-.6;y+=2) {
      // Perimeter service runs follow the slab and stay clear of loading marks.
      const edge=Math.min(x-f.x,f.x+f.w-x,y-f.y,f.y+f.h-y);
      if (edge>2.8) continue;
      const horizontal = Math.min(y-f.y,f.y+f.h-y)<Math.min(x-f.x,f.x+f.w-x);
      const r = horizontal?box(x-.72,y-.2,1.44,.4):box(x-.2,y-.72,.4,1.44);
      if (!clearBox(pad(r,.20),level,grid) || pockets.some(p=>overlap(pad(p.r,.4),r))) continue;
      if(road?.sections.some(s=>Math.hypot(s.x-x,s.y-y)<s.halfWidth+.85)) continue;
      if (lines.some(s=>s.axis==='h' ? x>=s.lo-.5 && x<=s.hi+.5 && Math.abs(y-s.fixed)<1.3
        : y>=s.lo-.5 && y<=s.hi+.5 && Math.abs(x-s.fixed)<1.3)) continue;
      candidates.push({x,y,r,horizontal,score:seedScore(x,y,seed)});
    }
    candidates.sort((a,b)=>b.score-a.score);
    const max=Math.ceil(f.w*f.h/56);
    let placed=0;
    for (const c of candidates) {
      if(placed>=max) break;
      if(taken.some(t=>Math.hypot(c.x-t.x,c.y-t.y)<3.6)) continue;
      taken.push(c);placed++;
      const {x,y,horizontal}=c;
      if(c.score>.88 && placed%2) drawn.push(`<use href="#${id('cover')}" x="${x}" y="${y}"/>`);
      else drawn.push(`<g transform="translate(${x} ${y}) rotate(${horizontal?0:90})">${rect(box(-.72,-.17,1.44,.34),`fill="url(#${id('drain')})" stroke="#475750" stroke-width=".07"`)}</g>`);
    }
  }
  return {markup:drawn.join(''),count:drawn.length};
}

function drawFreightYard(road: FreightRoad,aprons: Apron[],id: Id) {
  const rightOffsets=new Map(aprons.flatMap(a=>[...a.offsets]));
  const outline=freightOutline(road.sections,{rightOffsets});
  const edges=freightEdges(road.sections,{rightOffsets,inset:.21});
  const symbols=[];
  let nextArrow=7;
  for(const section of road.sections) {
    if(section.s<nextArrow || road.length-section.s<4) continue;
    const angle=Math.atan2(-section.nx,section.ny)*180/Math.PI;
    symbols.push(`<use href="#${id('arrow')}" transform="translate(${number(section.x)} ${number(section.y)}) rotate(${number(angle)})"/>`);
    nextArrow=section.s+12;
  }
  const floor=`<g fill="url(#${id('asphalt')})" stroke="#68716b" stroke-width=".085" stroke-linejoin="round"><path id="${id('road-outline')}" data-freight-pavement="" d="${outline}"/></g>`;
  const work=aprons.map((a,i)=>apronDrawing(a,i,id)).join('');
  // Both stripe runs follow the outside of the yard, leaving each loading mouth open.
  const stripe=`<path data-yard-edge="" d="${edges.left} ${edges.right}" fill="none" stroke="#efbb52" stroke-width=".105" stroke-linejoin="round"/>`;
  return floor+work+stripe+symbols.join('');
}

export function floorTreatment(level: SurveyLevel, {prefix='floor',seed=17}={}) {
  const id = (name: string) => `${prefix}-${level.id}-${name}`;
  const grid=supportGrid(level);
  const network=planNetwork(level,grid);
  const runs=segments(network.paths);
  const road=level.id==='street' ? fitFreightRoad(level) : null;
  const aprons=fitAprons(road,level,seed,runs,r=>clearBox(r,level,grid));
  const pockets=fitPockets(runs,level,grid,seed,road).filter(p=>!aprons.some(a=>overlap(pad(a.r,.2),p.r)));
  const equipment=yardEquipment(aprons,id);
  const covers=serviceCovers(level,grid,runs,[...pockets,...aprons],seed,id,road);
  const path=runs.map(line).join(' ');
  const masks = `<mask id="${id('support')}" maskUnits="userSpaceOnUse" x="-33" y="-33" width="66" height="66"><g fill="white">${level.floors.map(r=>rect(r)).join('')}</g><g fill="black">${grid.blocks.map(r=>rect(r)).join('')}</g></mask>`;
  const travel = `<path d="${path}" fill="none" stroke-linejoin="round" stroke-linecap="round"/>`;
  // The same path cuts a quiet concrete margin around both the lane and its flared loading bays.
  const fieldMask=road?`<mask id="${id('tile-margin')}" maskUnits="userSpaceOnUse" x="-33" y="-33" width="66" height="66"><rect x="-33" y="-33" width="66" height="66" fill="white"/><use href="#${id('road-outline')}" fill="black" stroke="black" stroke-width="1.6" stroke-linejoin="round"/></mask>`:'';
  const frontage=northHallFrontage(level,id);
  const defs=definitions(id)+(frontage?.defs??'')+equipment.defs+masks+fieldMask+`<g id="${id('axis')}">${travel}</g>`;
  const axis = (color: string,width: number,extra='')=>`<use href="#${id('axis')}" stroke="${color}" stroke-width="${width}" ${extra}/>`;
  const base=level.floors.map(r=>rect(r,`fill="url(#${id(finish(r,level.id))})"`)).join('');
  const surface=base+(frontage?.surface??'');
  const bays=pockets.map((p,i)=>pocketDrawing(p,i,id)).join('');
  const routes=`<g mask="url(#${id('support')})">${axis('#153e40',.33)}${axis('#91e3d4',.16)}</g>`;
  const pavement=road?drawFreightYard(road,aprons,id):'';
  const paint=`<g mask="url(#${id('support')})">${pavement}${bays}${covers.markup}</g>`;
  return {defs,surface,paint,routes,
    stats:{routeLinks:network.paths.length,missing:network.missing,equipment:equipment.inventory,transferAprons:aprons.map(a=>[a.w,a.h]),
      loadingPockets:aprons.reduce((count,a)=>count+a.marks.length,0),servicePockets:pockets.length,serviceCovers:covers.count,straightRuns:runs.length},
  };
}
