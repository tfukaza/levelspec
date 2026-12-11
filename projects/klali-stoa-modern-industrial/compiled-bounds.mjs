import { closeSync, openSync, readSync } from "node:fs";
import { Box3, Matrix4, Quaternion, Vector3 } from "three";

/** Read the native exporter’s visible draws and architectural survey from its canonical visual GLB or LSA1 interchange. */
export function compiledBounds(path) {
  const fd = openSync(path,"r");
  function read(at,size) {
    const out = Buffer.allocUnsafe(size);
    let done = 0;
    while (done < size) {
      const bytes = readSync(fd,out,done,size-done,at+done);
      if (!bytes) throw Error("Truncated native visual export");
      done += bytes;
    }
    return out;
  }
  try {
    const offset = read(0,4).toString("ascii") === "LSA1" ? 16 : 0;
    const header = read(offset,20);
    if (header.toString("ascii",0,4) !== "glTF" || header.readUInt32LE(4) !== 2) throw Error("Expected native visual GLB");
    const size = header.readUInt32LE(12), binary = offset+20+size+8;
    const doc = JSON.parse(read(offset+20,size).toString("utf8"));
    const fields = new Map(), indices = new Map(), meshes = [];
    function vectors(index,width) {
      if (fields.has(index)) return fields.get(index);
      const a = doc.accessors[index], v = doc.bufferViews[a.bufferView], stride = v.byteStride ?? width*4;
      if (a.componentType !== 5126 || a.type !== "VEC"+width || a.sparse || v.extensions) throw Error("Unexpected native vector accessor");
      const raw = read(binary+(v.byteOffset??0)+(a.byteOffset??0), (a.count-1)*stride+width*4);
      const out = new Float32Array(a.count*width);
      for (let i=0;i<a.count;i++) for (let k=0;k<width;k++) out[i*width+k] = raw.readFloatLE(i*stride+k*4);
      fields.set(index,out);
      return out;
    }
    function referenced(index) {
      if (indices.has(index)) return indices.get(index);
      const a = doc.accessors[index], v = doc.bufferViews[a.bufferView];
      const width = {5121:1,5123:2,5125:4}[a.componentType];
      if (!width || a.type !== "SCALAR" || a.sparse || v.extensions) throw Error("Unexpected native index accessor");
      const raw = read(binary+(v.byteOffset??0)+(a.byteOffset??0),a.count*width), unique = new Set();
      for (let i=0; i<a.count; i++) unique.add(raw.readUIntLE(i*width,width));
      const used = Uint32Array.from(unique);
      indices.set(index,used);
      return used;
    }
    const point = new Vector3();
    function visit(i,parent) {
      const node = doc.nodes[i];
      const local = node.matrix ? new Matrix4().fromArray(node.matrix) : new Matrix4().compose(
        new Vector3(...node.translation??[0,0,0]), new Quaternion(...node.rotation??[0,0,0,1]), new Vector3(...node.scale??[1,1,1]));
      const world = parent.clone().multiply(local);
      if (node.mesh !== undefined) {
        const bounds = new Box3();
        let frames = [world];
        const attrs = node.extensions?.EXT_mesh_gpu_instancing?.attributes;
        if (attrs) {
          const n = doc.accessors[Object.values(attrs)[0]].count;
          frames = Array.from({length:n},(_,j) => {
            const t=new Vector3(), r=new Quaternion(), s=new Vector3(1,1,1);
            if (attrs.TRANSLATION !== undefined) t.fromArray(vectors(attrs.TRANSLATION,3),j*3);
            if (attrs.ROTATION !== undefined) r.fromArray(vectors(attrs.ROTATION,4),j*4);
            if (attrs.SCALE !== undefined) s.fromArray(vectors(attrs.SCALE,3),j*3);
            return world.clone().multiply(new Matrix4().compose(t,r,s));
          });
        }
        for (const frame of frames) for (const primitive of doc.meshes[node.mesh].primitives) {
          const vertices = vectors(primitive.attributes.POSITION,3);
          if (primitive.indices === undefined) {
            for (let at=0; at<vertices.length; at+=3) bounds.expandByPoint(point.fromArray(vertices,at).applyMatrix4(frame));
          } else {
            for (const index of referenced(primitive.indices)) bounds.expandByPoint(point.fromArray(vertices,index*3).applyMatrix4(frame));
          }
        }
        if (!bounds.isEmpty()) meshes.push({id:node.name,objectId:node.extras?.objectId??node.name,visible:true,
          bounds:[bounds.min.toArray(),bounds.max.toArray()]});
      }
      for (const child of node.children??[]) visit(child,world);
    }
    const zUp = new Matrix4().makeRotationX(Math.PI/2);
    for (const i of doc.scenes[doc.scene??0].nodes) visit(i,zUp);
    return {meshes,batches:[],architecture:doc.extras.superspec.architecture};
  } finally { closeSync(fd); }
}
