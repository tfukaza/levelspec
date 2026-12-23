import { ShapeUtils, Vector2 } from "three";
import ClipperLib, { type Path, type PolyTree } from "clipper-lib";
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
  add(polygon: Point[], holes: Point[][] = []) {
    // Validate the same coordinates the AML compiler and the f32 renderer will receive.
    polygon = polygon.map(([x,y]) => [amlCoordinate(x),amlCoordinate(y)]);
    if (polygon.length < 3 || Math.abs(signedArea(polygon)) < 1e-8) return;
    const base = this.points.length;
    const vectors = (p: Point[]) => p.map(([x,y]) => new Vector2(x,y));
    const triangles = ShapeUtils.triangulateShape(vectors(polygon), holes.map(vectors));
    const vertices = holes.length ? [...polygon, ...holes.flat()] : polygon;
    this.points.push(...vertices);
    for (const [a,b,c] of triangles) {
      const [[ax,ay],[bx,by],[cx,cy]] = [a,b,c].map(i=>vertices[i].map(Math.fround));
      const area = (bx-ax)*(cy-ay)-(by-ay)*(cx-ax);
      if (Math.abs(signedArea([vertices[a],vertices[b],vertices[c]])) < 1e-8) continue;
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
  /** Include another footprint in this mask without mutating its source triangles. */
  include(shape: SurfaceMesh) {
    const base = this.points.length;
    this.points.push(...shape.points);
    for (const face of shape.triangles) this.triangles.push(face.map(i => base + i));
  }
  /** Match the AML millimeter grid for shared surface edges. */
  private paths() {
    const points = this.points.map(([x,y]) => ({X:Math.round(x*1000), Y:Math.round(y*1000)}));
    return this.triangles.map(face => face.map(i => points[i]));
  }
  /** Rebuild nested islands with holes in their immediate parent polygon only. */
  private static fromTree(tree: PolyTree) {
    const meters = (path: Path): Point[] => path.map(p => [p.X/1000, p.Y/1000]);
    const result = new SurfaceMesh();
    for (let node = tree.GetFirst(); node; node = node.GetNext()) {
      if (!node.IsHole()) result.add(meters(node.Contour()), node.Childs().map(hole => meters(hole.Contour())));
    }
    return result;
  }
  /** Cut all higher surfaces at once, retaining islands and interior holes. */
  without(mask: SurfaceMesh): SurfaceMesh {
    if (!this.triangles.length || !mask.triangles.length) return this;
    const solver = new ClipperLib.Clipper();
    solver.AddPaths(this.paths(), ClipperLib.PolyType.ptSubject, true);
    solver.AddPaths(mask.paths(), ClipperLib.PolyType.ptClip, true);
    const tree = new ClipperLib.PolyTree();
    const winding = ClipperLib.PolyFillType.pftNonZero;
    solver.Execute(ClipperLib.ClipType.ctDifference, tree, winding, winding);
    return SurfaceMesh.fromTree(tree);
  }
  /** Reserve a continuous expansion joint around the fitted panel field. */
  inset(width: number): SurfaceMesh {
    const outline = ClipperLib.Clipper.SimplifyPolygons(this.paths(), ClipperLib.PolyFillType.pftNonZero);
    const builder = new ClipperLib.ClipperOffset();
    builder.AddPaths(outline,ClipperLib.JoinType.jtMiter,ClipperLib.EndType.etClosedPolygon);
    const tree = new ClipperLib.PolyTree();
    builder.Execute(tree,-width*1000);
    return SurfaceMesh.fromTree(tree);
  }
  /** Render the sides and underside of a collision-only slab. Its top is the fitted paving. */
  shell(id: string, material: string, thickness: number) {
    const length = this.points.length;
    const points = [0, -thickness].flatMap(z => this.points.map(p => pointText([...p,z])));
    const triangles = this.triangles.map(([a,b,c]) => [a+length,c+length,b+length]);
    const ccw = signedArea(this.points) > 0;
    for (let i=0; i<length; i++) {
      const j = (i+1)%length;
      const [a,b] = ccw ? [i,j] : [j,i];
      triangles.push([a,a+length,b], [b,a+length,b+length]);
    }
    return `<terrain id="${id}" points="${points.join("; ")}" triangles="${triangles.map(t => t.join(" ")).join("; ")}" material="${material}" orientation="authored" collidable="false"/>`;
  }
  aml(id: string, material: string, top: number) {
    if (!this.triangles.length) return "";
    const points = this.points.map(p => pointText([...p,top])).join("; ");
    const triangles = this.triangles.map(t => t.join(" ")).join("; ");
    return `<terrain id="${id}" points="${points}" triangles="${triangles}" material="${material}" collidable="false"/>`;
  }
}

/** Follow the fitted course pitch, angle, phase, and stagger on a clipped footprint. */
export function pavingMeshes(surface: SurfaceMesh, pattern: FloorPattern) {
  const layers = new Map<string,SurfaceMesh>();
  const joints = new SurfaceMesh();
  const {panel, origin = [0,0], rotationRadians = 0, palette = ["#d8d5cc"], tile = [1,1], tones = [0],
    joint = {width:.032,color:"#a9a99e"}, stagger = 0} = pattern;
  if (!panel || !panel.every(v => v > 0)) return {layers, joints:surface};
  const local = surface.points.map(([x,y]) => offset([0,0],-rotationRadians,x-origin[0],y-origin[1]));
  const mod = (n:number,size:number) => (n%size+size)%size;
  const project = ([x,y]:Point) => offset(origin,rotationRadians,x,y);
  const strip = (ring:Point[], axis:number, lo:number, hi:number) =>
    clipPolygon(clipPolygon(ring,axis,lo,1),axis,hi,-1);
  const inset = joint.width/2;
  for (const index of surface.triangles) {
    const triangle = index.map(i => local[i]);
    const ys = triangle.map(p => p[1]+inset);
    for (let row = Math.floor(Math.min(...ys)/panel[1]); row <= Math.floor(Math.max(...ys)/panel[1]); row++) {
      const y = row*panel[1];
      joints.add(strip(triangle,1,y-inset,y+inset).map(project));
      const stripe = strip(triangle,1,y+inset,y+panel[1]-inset);
      if (stripe.length < 3) continue;
      const shift = mod(row,2) * stagger;
      const xs = stripe.map(p => p[0]+inset);
      for (let col = Math.floor(Math.min(...xs)/panel[0]+shift); col <= Math.floor(Math.max(...xs)/panel[0]+shift); col++) {
        const start = (col-shift)*panel[0];
        joints.add(strip(stripe,0,start-inset,start+inset).map(project));
        const panelPiece = strip(stripe,0,start+inset,start+panel[0]-inset);
        if (panelPiece.length < 3) continue;
        const color = palette[tones[mod(row,tile[1])*tile[0]+mod(col,tile[0])]] ?? palette[0];
        let mesh = layers.get(color);
        if (!mesh) layers.set(color, mesh = new SurfaceMesh());
        mesh.add(panelPiece.map(project));
      }
    }
  }
  return {layers,joints};
}
