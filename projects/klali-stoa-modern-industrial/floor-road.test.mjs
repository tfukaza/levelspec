import assert from 'node:assert/strict';
import test from 'node:test';
import { launchBrowser } from '../../../superspec/tools/browser.mjs';
import { readFloorSurvey } from './floor-survey.mjs';
import { fitFreightRoad } from './floor-road.mjs';
import { floorTreatment } from './floor-treatment.mjs';

const street = readFloorSurvey().levels.find(level => level.id === 'street');
const at = p => `(${p.x.toFixed(2)}, ${p.y.toFixed(2)}) m`;
const distance = (p, q) => Math.hypot(p.x - q.x, p.y - q.y);
const cross = (a,b,p) => (b.x-a.x)*(p.y-a.y) - (b.y-a.y)*(p.x-a.x);

test('the inside of each lane bend has room for its curb', () => {
  const { sections } = fitFreightRoad(street);
  for (let i=1; i<sections.length-1; i++) {
    const [a,b,c] = sections.slice(i-1,i+2);
    const twiceArea = Math.abs(cross(a,b,c));
    if (twiceArea < 1e-10) continue;
    // Circumradius from three actual centre stations, independent of the curve fitter.
    const radius = distance(a,b)*distance(b,c)*distance(a,c)/(2*twiceArea);
    assert.ok(radius > b.halfWidth, `At ${at(b)} the ${radius.toFixed(2)} m turn folds a ${b.halfWidth.toFixed(2)} m half-width.`);
  }
});

function checkSimpleOutline(points) {
  const last = points.length - 1;
  const segments = points.slice(0,-1).map((a,index) => {
    const b = points[index+1];
    return {a,b,index,left:Math.min(a.x,b.x),right:Math.max(a.x,b.x)};
  }).sort((a,b) => a.left-b.left);
  for (let i=0; i<segments.length; i++) {
    const s=segments[i];
    for (let j=i+1; j<segments.length && segments[j].left<=s.right; j++) {
      const t=segments[j], separation=Math.abs(s.index-t.index);
      if (separation<=1 || separation===last-1) continue;
      const crossing = cross(s.a,s.b,t.a)*cross(s.a,s.b,t.b)<0 && cross(t.a,t.b,s.a)*cross(t.a,t.b,s.b)<0;
      assert.ok(!crossing,`Self-intersecting freight pavement near ${at(s.a)}.`);
    }
  }
}

test('the rendered pavement clears the survey and opens gradually at both forecourts', async () => {
  const plan = floorTreatment(street);
  const { sections } = fitFreightRoad(street);
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage();
    await page.setContent(`<svg xmlns="http://www.w3.org/2000/svg"><defs>${plan.defs}</defs>${plan.paint}</svg>`);
    const { outline, mouths } = await page.locator('[data-freight-pavement]').evaluate((path, sections) => {
      const length=path.getTotalLength(), count=Math.ceil(length/.075);
      const outline=Array.from({length:count+1},(_,i) => {
        const {x,y}=path.getPointAtLength(length*i/count);
        return {x,y};
      });
      const mouths=[1,-1].map(sign => sections.filter(p=>Math.abs(p.x)<11 && p.y*sign>18).map(p=>{
        let width=p.halfWidth;
        // Measure expansion of the rendered fill across the road, in the local normal frame.
        while (width<15 && path.isPointInFill(new DOMPoint(p.x-p.nx*(width+.05),p.y-p.ny*(width+.05)))) width+=.05;
        return {x:p.x,y:p.y,s:p.s,width:width-p.halfWidth};
      }));
      return {outline,mouths};
    },sections);
    const within=(p,r) => p.x>=r.x && p.y>=r.y && p.x<=r.x+r.w && p.y<=r.y+r.h;
    const barriers=[...street.stairs,...street.obstacles];
    for (const p of outline) {
      assert.ok(street.floors.some(r=>within(p,r)),`Pavement leaves the survey at ${at(p)}`);
      const blocker=barriers.find(r=>within(p,r));
      assert.ok(!blocker,`Pavement edge crosses ${blocker?.id} at ${at(p)}`);
    }
    checkSimpleOutline(outline);
    for(const mouth of mouths){
      // A working yard should be able to hold at least a container width beyond the through lane.
      assert.ok(mouth.some(p=>p.width>2.44),'Missing full-depth loading ground along a forecourt.');
      for(const profile of [mouth,[...mouth].reverse()]){
        assert.ok(profile[0].width<.10,'The lot cuts off abruptly where it meets the through lane.');
        const deep=profile.findIndex(p=>p.width>=1.25);
        const narrow=profile.slice(0,deep).findLast(p=>p.width<.25);
        const run=Math.abs(profile[deep].s-narrow.s);
        assert.ok(run>1,`The lot edge widens by a metre in only ${run.toFixed(2)} m of travel from ${at(narrow)} to ${at(profile[deep])}.`);
      }
    }
  } finally { await browser.close(); }
});
