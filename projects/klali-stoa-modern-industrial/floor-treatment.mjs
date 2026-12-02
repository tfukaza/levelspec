import { makeProp } from '../../../superspec/tools/plaza-generator/geometry.mjs';
import { stoaMetricKit } from '../../../superspec/tools/plaza-generator/metric-kit.mjs';
import { drawProp } from '../../../superspec/tools/plaza-generator/symbols.mjs';
import { floorFinishDefinitions } from '../../../superspec/tools/plaza-generator/floor-finish.mjs';

export const sharedFloorDefinitions = floorFinishDefinitions(['asphalt', 'granite']);

const step = .5;
const side = 129;
const origin = -32;
const cells = side * side;
const shifts = [1, side, -1, -side];
const number = v => Number(v.toFixed(3));
const point = id => [origin + id % side * step, origin + Math.floor(id / side) * step];
const inside = (r, x, y) => x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;
const overlap = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const box = (x, y, w, h) => ({x, y, w, h});
const pad = (r, a) => box(r.x - a, r.y - a, r.w + 2*a, r.h + 2*a);
const rect = (r, attrs = '') => `<rect x="${number(r.x)}" y="${number(r.y)}" width="${number(r.w)}" height="${number(r.h)}" ${attrs}/>`;

// A 0.5 m lattice carries walking lines. Test an expanded cell against walls and the
// union of the floor plates, so a seam between coplanar brushes remains traversable.
function supportGrid(level) {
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

function snap([x, y], grid) {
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
function walk(start, goal, grid, existing) {
  if (start < 0 || goal < 0) return [];
  const costs = new Uint32Array(cells*4).fill(0xffffffff);
  const previous = new Int32Array(cells*4).fill(-1);
  const buckets = [[]];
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

function planNetwork(level, grid) {
  const anchors = new Map();
  const links = [];
  const node = (id, xy) => { anchors.set(id, xy); return id; };
  const link = (a, b) => links.push([a,b]);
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
      const add = (name,x,y) => node(name+s,[x,y*s]);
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
  const ends = new Map();
  for (const stair of level.stairs) {
    const lower = stair.from === level.id;
    const end = lower ? stair.low : stair.high;
    const other = lower ? stair.high : stair.low;
    const sign = Math.sign(end[1]);
    const distance = Math.hypot(end[0]-other[0], end[1]-other[1]);
    node(stair.id,end.map((v,i)=>v+.5*(v-other[i])/distance));
    ends.set(stair.id, end);
    let dest;
    if (level.id === 'court') dest = 'landing';
    else if (level.id === 'upper') dest = end[0]<0 ? 'west' : 'terrace';
    else if (end[0]<-15) dest = sign ? 'dockW'+sign : 'west';
    else dest = end[0]<0 ? 'approach'+sign : 'dockE'+sign;
    link(dest,stair.id);
  }
  const used = new Set(), missing = [], paths = [], apronPaths = [];
  const nodes = new Map([...anchors].map(([name,xy])=>{
    const index=snap(xy,grid);
    // A displaced stair approach could create a diagonal or blocked last
    // step. Require the outward half-metre sample to meet the true tread edge.
    if(ends.has(name) && (index<0 || point(index).some((v,i)=>Math.abs(v-xy[i])>.001)))return [name,-1];
    return [name,index];
  }));
  for (const [a,b] of links) {
    const path = walk(nodes.get(a), nodes.get(b), grid, used);
    if (!path.length) {missing.push([a,b]);continue;}
    for (const id of path) used.add(id);
    const coords = path.map(point);
    if (ends.has(b)) coords.push(ends.get(b));
    paths.push(coords);
    if (level.id === 'street' && (
      (a.startsWith('quay') && b.startsWith('dock')) ||
      (a.startsWith('dockE') && b==='colonnade') ||
      (a==='east' && b==='colonnade')
    )) apronPaths.push(coords);
  }
  return {paths, apronPaths, missing};
}

function segments(paths) {
  // Merge collinear half-metre edges, including common trunks used by several
  // destinations. Drawing a repeated path would accumulate dashes and joints.
  const axes = new Map();
  for (const coords of paths) for (let i=1;i<coords.length;i++) {
    const [a,b] = [coords[i-1],coords[i]];
    const vertical = a[0]===b[0];
    if (!vertical && a[1]!==b[1]) continue;
    const k = vertical?0:1, axis = vertical?'v':'h', fixed=a[k];
    const lo = Math.min(a[1-k], b[1-k]), hi = Math.max(a[1-k], b[1-k]);
    if (hi===lo) continue;
    const key = axis+fixed;
    if (!axes.has(key)) axes.set(key, []);
    axes.get(key).push([lo,hi]);
  }
  const result=[];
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
const line = ({axis,fixed,lo,hi}) => axis==='h' ? `M${lo} ${fixed}H${hi}` : `M${fixed} ${lo}V${hi}`;

const finishes = {
  dock: ['#c8c1b2',6,3,'#a39d8f'],
  slab: ['#cccac0',4,3,'#aaa99c'],
  hall: ['#d9d6c4',2.4,1.2,'#b6b29f'],
  sett: ['#bdc2b8',2,1,'#989e93'],
  asphalt: ['#787e79',6,6,'#626b67'],
  steel: ['#84938e',1,.5,'#546762'],
};
function definitions(id) {
  const pattern = (name,w,h,inner) => `<pattern id="${id(name)}" width="${w}" height="${h}" patternUnits="userSpaceOnUse">${inner}</pattern>`;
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
  patterns.push(`<g id="${id('arrow')}" fill="#e7d9a6"><path d="M-.59 -.072H.16v-.24L.65 0 .16 .31V.072h-.75z"/></g>`);
  patterns.push(`<g id="${id('cover')}" stroke="#5a6961" stroke-width=".05"><circle r=".36" fill="#89938a"/><circle r=".28" fill="none"/><path d="M-.15 -.1h.3m-.33 .1h.36m-.33 .1h.3"/><path d="M-.29 0h.04m.5 0h.04" stroke="#d2d2b9"/></g>`);
  return patterns.join('');
}
function finish(r,l) {
  switch (r.kind) {
    case 'base':return r.y>0?'dock':'slab';
    case 'hall':case 'balcony':return 'hall';
    case 'court':return 'sett';
    case 'bridge':case 'landing':return 'steel';
    case 'connector':case 'nook':return 'asphalt';
    case 'terrace':case 'alley':return 'sett';
    default:return l==='street'?'slab':'dock';
  }
}

const seedScore = (x,y,seed) => {
  const n = Math.sin(x*127.1+y*311.7+seed*74.7)*43758.5453;
  return n-Math.floor(n);
};

function clearBox(r, level, grid) {
  if (grid.blocks.some(b=>overlap(b,r))) return false;
  if (level.spawns.some(p=>inside(pad(r,.7),p.x,p.y))) return false;
  const plates=level.floors.filter(f=>overlap(r,f));
  if (plates.some(f=>inside(f,r.x,r.y) && inside(f,r.x+r.w,r.y+r.h))) return true;
  // A work apron can cross a coplanar brush edge. Split into cells at the
  // touching plate boundaries to avoid including an unsupported inside corner.
  if (plates.length<2) return false;
  const cuts=(k,s)=> [...new Set([r[k],r[k]+r[s],...plates.flatMap(f=>[f[k],f[k]+f[s]])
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
function fitPockets(lines, primary, level, grid, seed) {
  const tries=[];
  const sizes = level.id==='street' ? [[10.5,4],[7.6,3.2],[5.4,2.5],[3.5,1.8]] : [[4.8,2.15],[3.1,1.65]];
  for (const run of lines) {
    const h = run.axis==='h';
    for (const [length,depth] of sizes) {
      for (let a=Math.ceil(run.lo+.6); a+length<=run.hi-.5; a+=1) {
        for (const sign of [-1,1]) {
          const alongside = primary.some(s=>s.axis===run.axis && s.fixed===run.fixed && a>=s.lo && a+length<=s.hi);
          const shoulder = alongside ? 1.55 : .82;
          const offset = run.fixed+sign*shoulder;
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
          if (['bridge','balcony','landing','connector','nook'].includes(floor.kind)) continue;
          const service = ['base','lane-head','forecourt','colonnade'].includes(floor.kind);
          if (service && !alongside && length>5.4) continue;
          const origin = h ? [sign>0?a:a+length,offset] : [offset,sign>0?a+length:a];
          const angle = h ? (sign>0?0:180) : (sign>0?-90:90);
          tries.push({r,length,depth,origin,angle,floor,service,alongside,
            score:length+seedScore(a,b,seed)*2+(alongside?4:0)});
        }
      }
    }
  }
  tries.sort((a,b)=>b.score-a.score);
  const fitted=[];
  for (const bay of tries) {
    if (fitted.some(p=>overlap(pad(p.r,2.2),bay.r))) continue;
    if (fitted.filter(p=>p.floor===bay.floor).length>=(bay.floor.kind==='base'?4:2)) continue;
    fitted.push(bay);
  }
  return fitted;
}
function pocketDrawing(p,index,id) {
  const [x,y]=p.origin, w=p.length,h=p.depth;
  const pi=p.service?'#e5b85e':'#e5ddae';
  const name = p.service ? 'LD' : 'SV';
  const bays = p.equipment ? p.equipmentSlots : w>=7 ? 3 : w>=4.5 ? 2 : 1;
  const pitch=(w-.62)/bays;
  const details=[];
  for (let i=0;i<bays;i++) {
    const left=.3+i*pitch,right=left+pitch;
    const s=.4;
    const top=h-.46;
    details.push(`<path d="M${left+s} .26H${left}v${s}M${right-s-.08} .26h${s}v${s}M${left} ${top-s}v${s}h${s}M${right-s-.08} ${top}h${s}v-${s}" stroke="${pi}" stroke-width=".09" fill="none"/>`);
    if (i===0 && p.equipment) {
      const role=p.equipment;
      const symbolX=p.equipmentX, symbolY=p.equipmentY;
      details.push(`<use href="#${id('equipment-'+role)}" x="${number(symbolX)}" y="${number(symbolY)}"/>`);
    } else if (p.service && (bays===1?index%2===0:i!==bays-1)) {
      details.push(`<use href="#${id('skid-mark')}" x="${(left+right)/2}" y="${h/2-.08}"/>`);
    }
  }
  const textTurn=p.angle===180?180:p.angle===-90?180:0;
  const textX=p.service && bays>1?w-pitch/2-.3:w/2;
  const textY=bays===1 && (p.equipment || (p.service && index%2===0))?.23:h/2;
  return `<g transform="translate(${x} ${y}) rotate(${p.angle})">
    ${rect(box(0,0,w,h),`fill="url(#${id(p.service?'dock':'steel')})"`)}
    <path d="M0 0V${h}H${w}V0" fill="none" stroke="#4e5951" stroke-width=".075"/>
    ${rect(box(.05,h-.34,w-.10,.29),`fill="url(#${id('hatch')})"`)}
    ${details.join('')}
    <g transform="translate(${textX} ${textY}) rotate(${textTurn}) scale(1 -1)" text-anchor="middle" font-family="monospace" font-size=".38" font-weight="bold" fill="#484e46"><text>${name} ${String(index+1).padStart(2,'0')}</text></g>
  </g>`;
}

// Through lanes expand inside unobstructed forecourt rectangles. The concrete
// spans the lane itself, so a driver sees a working floor with an open mouth
// even where the thin shoulder alone cannot accommodate parked equipment.
function fitAprons(primary,level,grid,seed) {
  const choices=[];
  for(const r of primary) {
    const horizontal=r.axis==='h';
    for(const [w,h] of [[12,5.3],[10.5,5],[8,4.5]]) {
      for(let a=Math.ceil(r.lo);a+w<=r.hi;a+=.5) {
        for(const sign of [-1,1]) {
          const b=sign>0?r.fixed-1.5:r.fixed+1.5-h;
          const bounds=horizontal?box(a,b,w,h):box(b,a,h,w);
          if(!clearBox(pad(bounds,.09),level,grid))continue;
          const x=bounds.x+bounds.w/2,y=bounds.y+bounds.h/2;
          if(Math.abs(y)<10)continue;
          const origin=horizontal?[sign>0?a:a+w,sign>0?b:b+h]:[sign>0?b:b+h,sign>0?a+w:a];
          choices.push({r:bounds,w,h,origin,angle:horizontal?(sign>0?0:180):(sign>0?-90:90),
            score:w*h+seedScore(x,y,seed)*4});
        }
      }
    }
  }
  choices.sort((a,b)=>b.score-a.score);
  const chosen=[];
  for(const c of choices) {
    if(chosen.some(p=>Math.sign(p.r.y)===Math.sign(c.r.y))) continue;
    chosen.push(c);
  }
  return chosen;
}

function apronDrawing(a,i,id) {
  const {w,h,origin,angle}=a;
  const wheelSide=h-.49;
  const marks=[];
  for(let x=1.25;x<=w-1.7;x+=2.5) {
    marks.push(`<path d="M${x-.7} ${wheelSide-.18}v.18h1.4v-.18" fill="none" stroke="#ddad5a" stroke-width=".12"/>`);
    marks.push(`<use href="#${id('skid-mark')}" x="${x}" y="${wheelSide-.71}"/>`);
  }
  return `<g transform="translate(${origin}) rotate(${angle})">${rect(box(0,0,w,h),`fill="url(#${id('dock')})"`)}
  <path d="M0 .12h${w}M.3 ${h-.15}h${w-.6}" fill="none" stroke="#716e5b" stroke-width=".095"/>
  ${rect(box(.29,h-.34,w-.58,.22),`fill="url(#${id('hatch')})"`)}
  <path d="M.3 1.5h${w-.6}" fill="none" stroke="#eee0b7" stroke-width=".10" stroke-dasharray="1.1 .8"/>
  ${marks.join('')}<title>Transfer apron ${i+1}, ${w} × ${h} m</title></g>`;
}

function roadDetails(lines,level,grid,id) {
  const symbols=[];
  for(const run of lines) {
    if(run.hi-run.lo<8)continue;
    const h=run.axis==='h';
    const positions=run.hi-run.lo>18?[.27,.73]:[.54];
    for(const t of positions) {
      const a=run.lo+(run.hi-run.lo)*t;
      const x=h?a:run.fixed,y=h?run.fixed:a;
      if(!clearBox(box(x-.7,y-.7,1.4,1.4),level,grid))continue;
      const angle=h?(y>0?0:180):-90;
      symbols.push(`<use href="#${id('arrow')}" transform="translate(${number(x)} ${number(y)}) rotate(${angle})"/>`);
    }
  }
  return symbols.join('');
}

const equipmentFootprints={
  forklift:[3.35,1.6],
  'cooling-unit':[2.65,1.72],
  pallets:stoaMetricKit.pallets,
  'pump-skid':[1.8,1.12],
};

function fitEquipment(pockets,level,grid,runs,id) {
  const inventory=[];
  // Leave most spaces empty. The wider north dock can take a parked forklift,
  // while the service yard uses small cooled skids, pumps and timber pallets.
  const requests=[['forklift',1],['cooling-unit',-1],['pallets',1],['pump-skid',-1],['pallets',-1],['cooling-unit',1]];
  for(const [role,sign] of requests) {
    const [w,h]=equipmentFootprints[role];
    for(const p of pockets) {
      if(!p.service || p.equipment || Math.sign(p.r.y)!==sign)continue;
      // A forklift uses an unpartitioned stall if two standard cargo
      // positions would paint a divider underneath its forks.
      const slots=p.length>=7 && (p.length-.62)/2>=w+.35?2:1;
      const slotWidth=(p.length-.62)/slots;
      if(w+.35>slotWidth || h+.6>p.depth) continue;
      const x=.3+slotWidth/2,y=p.depth/2-.055;
      const a=p.angle*Math.PI/180,c=Math.round(Math.cos(a)),s=Math.round(Math.sin(a));
      const cx=p.origin[0]+c*x-s*y,cy=p.origin[1]+s*x+c*y;
      const bounds=box(cx-(c?w:h)/2,cy-(c?h:w)/2,c?w:h,c?h:w);
      if(!clearBox(pad(bounds,.2),level,grid))continue;
      const crosses=runs.some(r=>overlap(pad(bounds,.58),r.axis==='h'
        ?box(r.lo,r.fixed,r.hi-r.lo,.001):box(r.fixed,r.lo,.001,r.hi-r.lo)));
      if(crosses)continue;
      Object.assign(p,{equipment:role,equipmentX:x,equipmentY:y,equipmentSlots:slots});
      inventory.push(role);
      break;
    }
  }
  const defs=[...new Set(inventory)].map(role=>
    `<g id="${id('equipment-'+role)}">${drawProp(makeProp(role,[0,0],0,equipmentFootprints[role],'stoa'))}</g>`).join('');
  return {inventory,defs};
}

function serviceCovers(level,grid,lines,pockets,seed,id) {
  const drawn=[], taken=[];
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

export function floorTreatment(level, {prefix='floor',seed=17}={}) {
  const id = name => `${prefix}-${level.id}-${name}`;
  const grid=supportGrid(level);
  const network=planNetwork(level,grid);
  const runs=segments(network.paths);
  const primary=segments(network.apronPaths);
  const aprons=fitAprons(primary,level,grid,seed);
  const pockets=fitPockets(runs,primary,level,grid,seed).filter(p=>!aprons.some(a=>overlap(pad(a.r,.2),p.r)));
  const equipment=fitEquipment(pockets,level,grid,runs,id);
  const covers=serviceCovers(level,grid,runs,[...pockets,...aprons],seed,id);
  const path=runs.map(line).join(' ');
  const deck=level.id!=='street';
  const masks = `<mask id="${id('support')}" maskUnits="userSpaceOnUse" x="-33" y="-33" width="66" height="66"><g fill="white">${level.floors.map(r=>rect(r)).join('')}</g><g fill="black">${grid.blocks.map(r=>rect(r)).join('')}</g></mask>`;
  const travel = `<path d="${path}" fill="none" stroke-linejoin="round" stroke-linecap="round"/>`;
  const defs=definitions(id)+equipment.defs+masks+`<g id="${id('axis')}">${travel}</g>`;
  const axis = (color,width,extra='')=>`<use href="#${id('axis')}" stroke="${color}" stroke-width="${width}" ${extra}/>`;
  const surface=level.floors.map(r=>rect(r,`fill="url(#${id(finish(r,level.id))})"`)).join('');
  const bays=pockets.map((p,i)=>pocketDrawing(p,i,id)).join('');
  // Neutral paths inside the building remain part of its pale tiled floor.
  // The apron changes material at the hall threshold, keeping the service lanes legible.
  const roadway = primary.map(line).join(' ');
  const road = (fill,width) => `<path d="${roadway}" stroke="${fill}" stroke-width="${width}" fill="none" stroke-linejoin="round" stroke-linecap="square"/>`;
  const routes=`<g mask="url(#${id('support')})">${axis('#153e40',.33)}${axis('#91e3d4',.16)}</g>`;
  const pavement=deck?'':road('#58625d',3.22)+road('#d4b273',3.12)+road(`url(#${id('asphalt')})`,2.94)+roadDetails(primary,level,grid,id);
  const paint=`<g mask="url(#${id('support')})">${pavement}${aprons.map((a,i)=>apronDrawing(a,i,id)).join('')}${bays}${covers.markup}</g>`;
  return {defs,surface,paint,routes,
    stats:{routeLinks:network.paths.length,missing:network.missing,equipment:equipment.inventory,transferAprons:aprons.map(a=>[a.w,a.h]),loadingPockets:pockets.filter(p=>p.service).length,
      servicePockets:pockets.filter(p=>!p.service).length,serviceCovers:covers.count,straightRuns:runs.length},
  };
}
