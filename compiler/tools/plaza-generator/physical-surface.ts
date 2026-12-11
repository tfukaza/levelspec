import { ShapeUtils, Vector2 } from "three";
import { distance, edges, lerp, offset, signedArea, type Point } from "./geometry.ts";
import type { FloorPattern } from "./plan-types.ts";

/** Use metre precision independent of a parcel's drawing scale. */
export const numberText = (n: number) => String(Number(n.toFixed(6)));
export const pointText = (p: number[]) => p.map(numberText).join(" ");
function amlCoordinate(value: number): number {
  const scaled = Math.abs(value) * 1000;
  return Math.sign(value) * Math.floor(scaled + .5 + Number.EPSILON * Math.max(1,scaled)) / 1000;
}

/** A parcel can cross a tile several times. Clip its triangulation, retaining all islands. */
function clipPolygon(polygon: Point[], axis: number, limit: number, side: number): Point[] {
  const result: Point[] = [];
  for (const [a,b] of edges(polygon)) {
    const start = side * (a[axis]-limit);
    const end = side * (b[axis]-limit);
    if (start >= 0) result.push(a);
    if ((start > 0 && end < 0) || (start < 0 && end > 0)) result.push(lerp(a,b,start/(start-end)));
  }
  return result;
}

function clipEdge(points: Point[], a: Point, b: Point, sign = 1): Point[] {
  const side = (p: Point) => sign*((b[0]-a[0])*(p[1]-a[1])-(b[1]-a[1])*(p[0]-a[0]));
  const result: Point[] = [];
  for (const [p,q] of edges(points)) {
    const u = side(p), v = side(q);
    if (u >= 0) result.push(p);
    if (u*v < 0) result.push(lerp(p,q,u/(u-v)));
  }
  return result;
}

/** Mitered rails keep a measured width across consecutive segments of a fitted centreline. */
export function parallelLine(path: Point[], displacement: number): Point[] {
  const normals = path.slice(1).map((b,i): Point => {
    const a = path[i], length = distance(a,b);
    return length > 1e-8 ? [(a[1]-b[1])/length,(b[0]-a[0])/length] : [0,0];
  });
  return path.map(([x,y],i) => {
    const before = normals[Math.max(0,i-1)], after = normals[Math.min(normals.length-1,i)];
    const factor = displacement / Math.max(.1, 1+before[0]*after[0]+before[1]*after[1]);
    return [x+(before[0]+after[0])*factor, y+(before[1]+after[1])*factor];
  });
}

/** Collect planar triangles per authored feature and finish. Positive winding faces up. */
export class SurfaceMesh {
  readonly points: Point[] = [];
  readonly triangles: number[][] = [];
  add(polygon: Point[]) {
    // Validate the same coordinates the AML compiler and the f32 renderer will receive.
    polygon = polygon.map(([x,y]) => [amlCoordinate(x),amlCoordinate(y)]);
    if (polygon.length < 3 || Math.abs(signedArea(polygon)) < 1e-8) return;
    const base = this.points.length;
    const triangles = ShapeUtils.triangulateShape(polygon.map(([x,y]) => new Vector2(x,y)), []);
    this.points.push(...polygon);
    for (const [a,b,c] of triangles) {
      const [[ax,ay],[bx,by],[cx,cy]] = [a,b,c].map(i=>polygon[i].map(Math.fround));
      const area = (bx-ax)*(cy-ay)-(by-ay)*(cx-ax);
      if (Math.abs(signedArea([polygon[a],polygon[b],polygon[c]])) < 1e-8) continue;
      if (Math.abs(area) > 1e-8) this.triangles.push((area > 0 ? [a,b,c] : [b,a,c]).map(i => base+i));
    }
  }
  stroke(path: Point[], width: number) {
    if (path.length < 2 || !(width > 0)) return;
    const left = parallelLine(path,width/2), right = parallelLine(path,-width/2);
    for (let i=1;i<path.length;i++) this.add([right[i-1],right[i],left[i],left[i-1]]);
  }
  /** Intersect triangles with a triangulated parcel even at concave or oblique seams. */
  clippedTo(mask: SurfaceMesh): SurfaceMesh {
    const result = new SurfaceMesh();
    for (const face of this.triangles) {
      const triangle = face.map(i => this.points[i]);
      for (const clipFace of mask.triangles) {
        let piece = triangle;
        for (const [a,b] of edges(clipFace.map(i => mask.points[i]))) {
          piece = clipEdge(piece,a,b);
          if (piece.length < 3) break;
        }
        if (piece.length >= 3) result.add(piece);
      }
    }
    return result;
  }
  /** Keep the concrete outside a quay field while the surveyed stone remains visible inside. */
  without(mask: SurfaceMesh): SurfaceMesh {
    let pieces = this.triangles.map(face=>face.map(i=>this.points[i]));
    for (const face of mask.triangles) {
      const sides = edges(face.map(i=>mask.points[i]));
      const accepted: Point[][] = [];
      for (let piece of pieces) {
        if (sides.some(([a,b])=>piece.every(([x,y])=>(b[0]-a[0])*(y-a[1])-(b[1]-a[1])*(x-a[0]) <= 0))) {
          accepted.push(piece);
          continue;
        }
        for (const [a,b] of sides) {
          const outside = clipEdge(piece,a,b,-1);
          if (outside.length >= 3 && Math.abs(signedArea(outside)) > 1e-8) accepted.push(outside);
          piece = clipEdge(piece,a,b);
          if (piece.length < 3 || Math.abs(signedArea(piece)) <= 1e-8) break;
        }
      }
      pieces = accepted;
    }
    const result = new SurfaceMesh();
    for (const piece of pieces) result.add(piece);
    return result;
  }
  aml(id: string, material: string, top: number) {
    if (!this.triangles.length) return "";
    const points = this.points.map(p => pointText([...p,top])).join("; ");
    const triangles = this.triangles.map(t => t.join(" ")).join("; ");
    return `<terrain id="${id}" points="${points}" triangles="${triangles}" material="${material}" collidable="false"/>`;
  }
}

/** Follow the fitted course pitch, angle, phase, and stagger on a clipped footprint. */
export function pavingMeshes(ring: Point[], pattern: FloorPattern): Map<string,SurfaceMesh> {
  const layers = new Map<string,SurfaceMesh>();
  const {panel, origin = [0,0], rotationRadians = 0, palette = ["#d8d5cc"], tile = [1,1], tones = [0],
    joint = {width:.032,color:"#a9a99e"}, stagger = 0} = pattern;
  if (!panel || !panel.every(v => v > 0)) return layers;
  const local = ring.map(([x,y]) => offset([0,0],-rotationRadians,x-origin[0],y-origin[1]));
  const indices = ShapeUtils.triangulateShape(local.map(([x,y]) => new Vector2(x,y)), []);
  const mod = (n:number,size:number) => (n%size+size)%size;
  for (const index of indices) {
    const triangle = index.map(i => local[i]);
    const ys = triangle.map(p => p[1]), xs = triangle.map(p => p[0]);
    for (let row = Math.floor(Math.min(...ys)/panel[1]); row <= Math.floor(Math.max(...ys)/panel[1]); row++) {
      const inset = joint.width/2;
      const stripe = clipPolygon(clipPolygon(triangle,1,row*panel[1]+inset,1),1,(row+1)*panel[1]-inset,-1);
      if (stripe.length < 3) continue;
      const shift = mod(row,2) * stagger;
      for (let col = Math.floor(Math.min(...xs)/panel[0]+shift); col <= Math.floor(Math.max(...xs)/panel[0]+shift); col++) {
        const start = (col-shift)*panel[0];
        const panelPiece = clipPolygon(clipPolygon(stripe,0,start+inset,1),0,start+panel[0]-inset,-1);
        if (panelPiece.length < 3) continue;
        const color = palette[tones[mod(row,tile[1])*tile[0]+mod(col,tile[0])]] ?? palette[0];
        let mesh = layers.get(color);
        if (!mesh) layers.set(color, mesh = new SurfaceMesh());
        mesh.add(panelPiece.map(([x,y]) => offset(origin,rotationRadians,x,y)));
      }
    }
  }
  return layers;
}
