import * as THREE from "three";
import type { CpuField, MaterialShading } from "./shade.ts";
import { GpuBaker, gpuBakeUnsupported, nextTurn, type AtlasMaps, type FieldTexels, type StackInput } from "./bake.ts";
import type { GraphNode } from "./bake-graph.ts";
import { bakeGeometry, carryIndexedTints, commitPositions, displayGeometry, placeDisplayGeometry, type AtlasLayout, type AtlasProgramLayout } from "./atlas.ts";
import { carryMeshAttributes, meshAttributeNames } from "./mesh-attributes.ts";
import { shareInstanceAttributes } from "./batch.ts";
import { imageIdentity } from "./textures.ts";

/**
 * GPU-baked maps for the meshes of a shaded scene (the scene view's default look). Each mesh has two looks: the
 * material that evaluates its program per pixel (shade.ts), and an ordinary standard material with maps baked from the
 * same program over the mesh's receiver atlas on the GPU (bake.ts, atlas.ts), drawn with the atlas's own geometry.
 * The baked look is what a settled scene shows; the per-pixel look is shown while a value is being changed, and first
 * when it is ready first. Everything here is a PREVIEW of the CPU bake: nothing is saved or exported.
 *
 * A scene is prepared before it is displayed (`prepare`): its programs compile, its CPU fields are baked and its maps
 * drawn while the scene before it stays on screen; `commit` then puts the looks on the meshes.
 *
 * Ownership and keys (what later stages build on):
 * - A mesh's maps are the nodes of a pass graph (bake-graph.ts), each a texture named by what it holds. The evaluate
 *   nodes are named by `GpuBaker.atlasKey`: the program, its uniform values and images, the receiver layout's content,
 *   the receiver's features and the CPU fields it read; the normal by the height it was made from. The graph owns the
 *   textures: a node is shared by every mesh that wants the same texels and kept for a while after its last user, so
 *   going back to a scene, or rebuilding the scene for an edit to another material, shows them again without drawing.
 *   This module only holds each mesh's use of its nodes and the allowance for what is on screen.
 * - A mesh keeps both looks alive (two materials, two geometries), so switching between them compiles nothing.
 * - Only nodes whose key changed are drawn again: the meshes of a changed material, and of those only what the change reaches.
 * - An instanced batch (batch.ts) is one mesh here, with one atlas: its template's. Its maps are baked once, in the
 *   batch's own space, and every instance shows them; nothing in the key names a placement. The baked look's geometry
 *   takes the per-instance attributes of the geometry the batch came with.
 */

type Uniforms = Record<string, THREE.IUniform>;

/** One mesh to bake: the program to bake (a hybrid plan's shader when the program has CPU-only parts) and its inputs. */
export interface SceneBakeTarget {
  mesh: THREE.Mesh;
  /** The material assignment the mesh shows. */
  material: string;
  /** The mesh's per-pixel look; the mesh shows it, with the geometry it has when the scene is committed, until its maps do. */
  shader: THREE.Material;
  shading: MaterialShading;
  /** The program's parameter, seed and image uniforms and the receiver's own; shared objects, so edits reach the bake. */
  uniforms: Uniforms;
  layout: AtlasLayout;
  /** Places the atlas display triangles on their receiver; it never changes the sampled texels. */
  materialOrigin?: [number, number, number];
  /** Names the receiver inputs that are textures (its features), for the bake key. */
  receiver: string;
  /** Physical size of the UV square for `uv` mapping, meters. */
  extent: [number, number];
  /** The receiver the CPU bakes this mesh's fields for, when it is not named as the mesh is (an instanced batch's template). */
  fieldsId?: string;
  /**
   * A layered slot's weathering layers over `shading` (the base): the mesh's maps are composed from the planes of the
   * base and each layer on the GPU (`GpuBaker.bakeStack`), not baked from one program.
   */
  stack?: StackInput;
  /** Canonical normal texture on the target atlas, retained by the caller. */
  normalMap?: THREE.Texture;
  /** Why the mesh cannot be baked, known before any bake (a layered slot whose layers have no GPU plan). */
  unsupported?: string;
}

/** A CPU field a target's bake reads: the base's, kept by its sampler uniform, or a layer's (not a plane beneath it), by `<layer>/<uniform>`. */
interface WantedField { request: string; slot: string; field: CpuField; shading: MaterialShading; uniforms: Uniforms }

/** The CPU fields of a target, in the order they are asked for: the base's, then each layer's (`stack.<k>/<field>` to the source). */
function wantedFields(target: SceneBakeTarget): WantedField[] {
  const own = (target.shading.shader.cpuFields ?? []).map(field => ({ request: field.name, slot: field.uniform, field, shading: target.shading, uniforms: target.uniforms }));
  const layered = (target.stack?.layers ?? []).flatMap(layer => (layer.shading.shader.cpuFields ?? []).filter(field => !field.name.startsWith("below."))
    .map(field => ({ request: `${layer.id}/${field.name}`, slot: `${layer.id}/${field.uniform}`, field, shading: layer.shading, uniforms: layer.uniforms })));
  return [...own, ...layered];
}

/**
 * CPU-baked fields for hybrid programs, by mesh: one entry per requested name, on the mesh's atlas grid. Null when
 * superseded. `planes` lists, for each name, the external planes the field reads (the occluder service's `shadow`,
 * `occlusion`, `sunExposure`): the source binds them. `keys`, when the source gives them, name for each field the
 * content of the planes it was baked from, so a field whose planes did not change keeps its identity (and the textures
 * drawn from it) through a request made for another plane. A mesh whose bake failed carries the engine's reason.
 */
export type FieldSource = (requests: { mesh: string; names: string[]; planes: string[][] }[]) =>
  Promise<Map<string, { width: number; height: number; fields: Float32Array[]; keys?: string[] } | { error: string }> | null>;

/** Which renderer draws a run's looks: the WebGL view itself, or the WebGPU editor from maps read over (`SceneBakeHost.bakedLook`). */
export type SceneBakeBackend = "webgl" | "webgpu";

/** What the scene view gives the baker. */
export interface SceneBakeHost {
  baker(): GpuBaker;
  /** Prepares a standard material for the scene (shadow style, view settings) before maps and live operations go on. */
  style(material: THREE.MeshStandardMaterial): void;
  /**
   * Compiles materials as they will be drawn (each on its mesh's shadow settings, with a geometry), without blocking the
   * page, for the renderer that draws the run they belong to.
   */
  compile(items: { mesh: THREE.Mesh; geometry: THREE.BufferGeometry; material: THREE.Material }[], backend: SceneBakeBackend): Promise<void>;
  /** Whether the mesh is still part of the displayed scene. */
  displayed(mesh: THREE.Mesh): boolean;
  /** Draws a frame. */
  draw(): void;
  report(status: SceneBakeStatus): void;
  /**
   * For a run the WebGPU editor draws: makes a mesh's baked look from its complete maps before the mesh shows them (the
   * maps are drawn on another device), its parameter-computed live arguments evaluated from `uniforms` as the bake read
   * them. Resolves false when the maps were superseded meanwhile, or with the reason the mesh keeps its per-pixel look.
   */
  bakedLook?(mesh: THREE.Mesh, maps: AtlasMaps, material: THREE.MeshStandardMaterial, geometry: THREE.BufferGeometry,
    program: AtlasProgramLayout, uniforms: Uniforms, current: () => boolean): Promise<boolean | { unsupported: string }>;
  /** For a run the WebGPU editor draws: a displayed mesh's look changed (`material` is the per-pixel look or the baked look's material). */
  shown?(mesh: THREE.Mesh, look: "shader" | "baked", material: THREE.Material): void;
  /** A baked look's material is disposed with its scene. */
  dropped?(material: THREE.MeshStandardMaterial): void;
}

export interface SceneBakeStatus {
  /** `baking` while any mesh waits for maps; `baked` when every mesh that can be baked shows its maps. */
  state: "baking" | "baked";
  meshes: number;
  baked: number;
  /** Meshes that stay on the per-pixel look, with the reason. */
  unsupported: Record<string, string>;
  /** Milliseconds from the start of the run (the scene's preparation, or the changed value) to the last map shown. */
  ms: number;
  /** Sums over the run's bakes, milliseconds: shader compiles, the evaluate and normals passes with mips, CPU field bakes. */
  compileMs: number;
  drawMs: number;
  fieldMs: number;
  /** Bakes drawn in the run, and bakes answered from maps already held. */
  drawn: number;
  reused: number;
  /** The same by node of the bakes' pass graphs: textures drawn, and textures that already held what was wanted. */
  nodesDrawn: number;
  nodesReused: number;
  /** GPU memory of the maps on screen. */
  bytes: number;
  /** Every complete texture the pass graph holds and their memory, and of those the ones without a user (kept for later). */
  graph: { nodes: number; bytes: number; idle: number; idleBytes: number };
  /** Whether the per-pixel looks are compiled, so a changed value shows per pixel at once (it is baked on settle either way). */
  shaderReady: boolean;
  /** One line per bake drawn: mesh, material and its milliseconds (c compile, e evaluate, n normals, m mips). */
  details: string[];
  /** Atlas sizes by mesh. */
  atlases: Record<string, string>;
  /**
   * Meshes of layered slots whose maps are composed from weathering layers on the GPU, and what their per-pixel look
   * (first look, edits and drags) shows: the base alone, since a layer reads the planes of the bake beneath it.
   */
  layers?: { meshes: number; perPixel: "base only" };
}

/** A scene being prepared (`SceneBaker.prepare`). */
export interface PreparedScene {
  /** Resolves when every mesh has its baked look ready or is known not to get one (also when the scene is given up). */
  ready: Promise<void>;
  /** Meshes whose baked look is not ready (yet, or ever). */
  unprepared(): THREE.Mesh[];
  /**
   * Displays the scene in place of the one before it: every mesh must already carry its per-pixel look
   * (`SceneBakeTarget.shader`); meshes whose maps are ready show them at once, the others when they are.
   * `shaderReady` says whether the per-pixel looks are compiled (see `SceneBaker.shadersReady`). Nothing happens if a
   * newer scene has been prepared since.
   */
  commit(shaderReady: boolean): void;
  /** Drops input field arrays after a finished bake whose maps will only be read. */
  releaseFields(): void;
  /** Gives the scene up, if it was never committed. */
  discard(): void;
}

interface Entry {
  target: SceneBakeTarget;
  program: AtlasProgramLayout;
  requiredFields: WantedField[];
  shaderGeometry: THREE.BufferGeometry;
  display?: THREE.BufferGeometry;
  bake?: THREE.BufferGeometry;
  /** The standard material of the baked look; its maps are placeholders until the first bake. */
  material?: THREE.MeshStandardMaterial;
  /** The entry's use of its bake's nodes; incomplete while a bake draws over them. */
  maps?: AtlasMaps;
  /** Edits asked for and edits baked: equal when the maps are up to date. */
  wanted: number;
  done: number;
  showing: "shader" | "baked";
  unsupported?: string;
  fields?: Record<string, FieldTexels>;
  fieldsKey?: string;
  /**
   * The next bake follows a changed plane, not a changed value: the per-pixel look has no planes at all, so the maps
   * on screen stay until the new ones are complete instead of being drawn over.
   */
  keepShown?: boolean;
}

/** The meshes of one shaded scene: prepared, then displayed until the next scene replaces them. */
interface Run {
  entries: Entry[];
  backend: SceneBakeBackend;
  fields?: FieldSource;
  fieldsInFlight: boolean;
  fieldsDirty: boolean;
  fieldRetries: number;
  /** Whether the scene is the displayed one: only then do its looks go on its meshes. */
  attached: boolean;
  /** Whether the per-pixel looks are compiled. */
  shaderReady: boolean;
  closed: boolean;
  pumping: boolean;
  settleAt: number;
  timer?: ReturnType<typeof setTimeout>;
  started: number;
  nextMapDraw: number;
  mapsChanged: boolean;
  heldNodes: Map<GraphNode, number>;
  heldBytes: number;
  totals: { compileMs: number; drawMs: number; fieldMs: number; drawn: number; reused: number; nodesDrawn: number; nodesReused: number };
  details: string[];
  /** Compiles of the baked looks' materials still under way. */
  materials: Promise<void>;
  /** Called whenever nothing is left to do for now. */
  idle?: () => void;
}

/** Pause after the last parameter change before its materials are baked again. */
const SETTLE_MS = 160;
const NO_TOTALS = { compileMs: 0, drawMs: 0, fieldMs: 0, drawn: 0, reused: 0, nodesDrawn: 0, nodesReused: 0 };
/**
 * `?bakedtints=on`: a baked look is multiplied by the vertex tints of the mesh it replaces, as the unbaked mesh is. A
 * generated fixture carries its paint there (an awning's stripes, a cage's colour, a sign's ground), which the atlas
 * geometry of a baked look does not have. Off unless asked for: a model whose meshes carry display colours that its
 * materials were not made to be multiplied by keeps the picture it had.
 */
const BAKED_TINTS = typeof location !== "undefined" && new URLSearchParams(location.search).get("bakedtints") === "on";

/**
 * Gives a baked look's geometry (`display`, three unshared vertices a triangle) the vertex tints of the geometry the
 * mesh came with (`source`), matched triangle by triangle on corner positions; a triangle the atlas cut (a face on a
 * pattern anchor's lattice) takes the tint of a source vertex at each corner's position, or white. Says whether the
 * source has any tint at all; without one the look's geometry is left as it was.
 */
export function carryTints(source: THREE.BufferGeometry, display: THREE.BufferGeometry, localBuilding = false): boolean {
  const tints = source.getAttribute("color"), from = source.getAttribute("position"), to = display.getAttribute("position");
  if (!tints || !from || !to || tints.itemSize < 3) return false;
  let tinted = false;
  for (let vertex = 0; vertex < tints.count && !tinted; vertex++) tinted = tints.getX(vertex) < 0.999 || tints.getY(vertex) < 0.999 || tints.getZ(vertex) < 0.999;
  if (!tinted) return false;
  const index = source.getIndex(), corners = index ? index.count : from.count;
  if (localBuilding && carryIndexedTints(source, display)) return true;
  delete display.userData.tintRotations;
  const key = (attribute: THREE.BufferAttribute | THREE.InterleavedBufferAttribute, vertex: number) =>
    `${Math.round(attribute.getX(vertex) * 2e3)},${Math.round(attribute.getY(vertex) * 2e3)},${Math.round(attribute.getZ(vertex) * 2e3)}`;
  // A triangle is named by its corners in their winding order, from the least: the two faces of a thin sheet (a sign's
  // front and back) lie on the same corners and may differ in tint.
  const wound = (keys: string[]) => { const first = keys.indexOf([...keys].sort()[0]); return [0, 1, 2].map(k => keys[(first + k) % 3]).join("|"); };
  const triangles = new Map<string, { keys: string[]; vertices: number[] }>(), anywhere = new Map<string, number>();
  for (let corner = 0; corner + 2 < corners; corner += 3) {
    const vertices = [0, 1, 2].map(k => index ? index.getX(corner + k) : corner + k), keys = vertices.map(vertex => key(from, vertex));
    triangles.set(wound(keys), { keys, vertices });
    keys.forEach((name, k) => { if (!anywhere.has(name)) anywhere.set(name, vertices[k]); });
  }
  const colors = new Float32Array(to.count * 3).fill(1);
  for (let corner = 0; corner + 2 < to.count; corner += 3) {
    const keys = [0, 1, 2].map(k => key(to, corner + k)), match = triangles.get(wound(keys));
    keys.forEach((name, k) => {
      const vertex = match ? match.vertices[match.keys.indexOf(name)] : anywhere.get(name);
      if (vertex !== undefined) colors.set([tints.getX(vertex), tints.getY(vertex), tints.getZ(vertex)], (corner + k) * 3);
    });
  }
  display.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  return true;
}

export class SceneBaker {
  private readonly fieldIdentities = new WeakMap<Float32Array, Promise<string>>();
  private current?: Run;
  private pending?: Run;
  /** Stand-ins for a baked look's maps while its material compiles, by color role. */
  private placeholders?: { color: THREE.Texture; data: THREE.Texture };
  private closed = false;

  constructor(private readonly host: SceneBakeHost) {}

  /** Meshes of the displayed scene that stay on the per-pixel look (the caller may refine their relief instead). */
  unbaked(): THREE.Mesh[] { return (this.current?.entries ?? []).filter(entry => entry.unsupported).map(entry => entry.target.mesh); }

  /** These evaluate the program on ordinary packet UVs. A receiver's baked atlas needs its own chart geometry. */
  footprintPrograms(): Map<THREE.Mesh, THREE.Material> {
    return new Map(this.current?.entries.map(({ target }) => [target.mesh, target.shader]));
  }

  /**
   * Starts preparing a newly shaded scene, which is not displayed yet: bake programs and baked-look materials compile,
   * CPU fields are asked for and maps are drawn as each becomes possible. `ready` resolves when every mesh has its
   * baked look ready or is known not to get one; the scene may be committed before that (the rest follows on screen).
   * A scene prepared earlier and never committed is given up. `backend` is the renderer that draws this scene's looks; a
   * run keeps its own, so bakes of an earlier scene still in flight go on as that scene's renderer draws them.
   */
  prepare(targets: SceneBakeTarget[], fields?: FieldSource, vertexTints: boolean | ((id: string) => boolean) = BAKED_TINTS,
    backend: SceneBakeBackend = "webgl"): PreparedScene {
    this.discard();
    const baker = this.host.baker();
    const run: Run = { entries: [], backend, fields, fieldsInFlight: false, fieldsDirty: true, fieldRetries: 0, attached: false, shaderReady: false, closed: false, pumping: false,
      settleAt: 0, started: performance.now(), nextMapDraw: 0, mapsChanged: false, heldNodes: new Map(), heldBytes: 0,
      totals: { ...NO_TOTALS }, details: [], materials: Promise.resolve() };
    for (const target of targets) {
      // A layered slot's maps are laid out as its stack's result: the base's live arguments, and the channels the stack has.
      const program = target.stack ? baker.stackProgram(target.shading, target.stack) : baker.atlasProgram(target.shading);
      // A mesh kept from the scene on screen may be showing that scene's baked look: its own geometry is beside it.
      const shaderGeometry = (target.mesh.userData.sourceGeometry as THREE.BufferGeometry | undefined) ?? target.mesh.geometry;
      const entry: Entry = { target, program, shaderGeometry, requiredFields: wantedFields(target), wanted: 1, done: 0, showing: "shader" };
      const sourceVertices = target.layout.sourceVertices;
      const vertexCount = shaderGeometry.getAttribute("position").count;
      const missingSourceVertices = meshAttributeNames(shaderGeometry).length > 0
        && (!sourceVertices || sourceVertices.some(vertex => vertex >= vertexCount));
      entry.unsupported = baker.unavailable() ?? target.unsupported ?? gpuBakeUnsupported(target.shading, true) ?? program.unsupported
        ?? (entry.requiredFields.length && !fields ? "the program needs CPU-baked fields" : undefined)
        ?? (missingSourceVertices ? "the atlas has no source vertices for the mesh inputs" : undefined)
        ?? (Math.max(target.layout.width, target.layout.height) > baker.maxAtlasEdge
          ? `the ${target.layout.width} × ${target.layout.height} atlas exceeds this GPU's ${baker.maxAtlasEdge}px texture edge` : undefined);
      run.entries.push(entry);
    }
    if (this.current) {
      // Claim maps for unchanged charts before new large walls displace them from the
      // bounded cache. Matching charts only sets priority: the graph still checks every
      // texel dependency, including moved weathering and material parameter edits.
      const previous = new Map(this.current.entries.filter(entry => entry.maps)
        .map(({ target }) => [target.mesh.name, target.layout.key]));
      const priority = (entry: Entry) => Number(previous.get(entry.target.mesh.name) === entry.target.layout.key);
      run.entries.sort((a, b) => priority(b) - priority(a));
    }
    this.pending = run;
    // The baked looks' materials compile beside the bake programs, on stand-in maps: the first bake only swaps textures in.
    const fresh = run.entries.filter(entry => !entry.unsupported);
    for (const entry of fresh) {
      entry.material = this.material(entry); entry.display = displayGeometry(entry.target.layout, entry.target.materialOrigin);
      shareInstanceAttributes(entry.shaderGeometry, entry.display);
      const sourceVertices = entry.target.layout.sourceVertices;
      if (sourceVertices) carryMeshAttributes(entry.shaderGeometry, entry.display, meshAttributeNames(entry.shaderGeometry), sourceVertices);
      // A batch's vertex tints (a repeated building's sign board and ink) carry as a mesh's do; three.js multiplies a
      // batch's per-instance tint into them.
      if ((typeof vertexTints === "function" ? vertexTints(entry.target.mesh.name) : vertexTints) && carryTints(entry.shaderGeometry, entry.display, !!entry.target.materialOrigin)) entry.material.vertexColors = true;
    }
    run.materials = this.host.compile(fresh.map(entry => ({ mesh: entry.target.mesh, geometry: entry.display!, material: entry.material! })), backend).catch(() => {});
    const settled = new Promise<void>(resolve => {
      run.idle = () => {
        if (run.closed || run.entries.every(entry => entry.unsupported || entry.done === entry.wanted)) resolve();
      };
    });
    void this.pump(run);
    return {
      ready: settled,
      unprepared: () => run.entries.filter(entry => entry.done !== entry.wanted).map(entry => entry.target.mesh),
      commit: shaderReady => this.commit(run, shaderReady),
      releaseFields: () => {
        if (run.entries.some(entry => !entry.unsupported && entry.done !== entry.wanted))
          throw new Error("Finish the bake before releasing its input fields.");
        run.fields = undefined;
        for (const entry of run.entries) entry.fields = undefined;
      },
      // Only this scene: a newer one being prepared is not this one's to give up.
      discard: () => { if (this.pending === run) this.discard(); },
    };
  }

  /** Gives up the scene being prepared. */
  private discard(): void {
    const run = this.pending;
    if (!run) return;
    this.pending = undefined;
    this.close(run);
  }

  private commit(run: Run, shaderReady: boolean): void {
    if (this.pending !== run || run.closed) return;
    this.reset();
    this.pending = undefined;
    this.current = run;
    run.attached = true;
    run.shaderReady = shaderReady;
    for (const entry of run.entries) {
      // The geometry the scene's packet gave the mesh, whichever look it shows.
      entry.target.mesh.userData.sourceGeometry = entry.shaderGeometry;
      if (!entry.unsupported && entry.done === entry.wanted) this.display(run, entry);
    }
    this.report(run);
    void this.pump(run);
  }

  /** The per-pixel looks of the displayed scene are compiled: a changed value shows per pixel from now on. */
  shadersReady(): void {
    if (!this.current) return;
    this.current.shaderReady = true;
    this.report(this.current);
  }

  /** Whether the displayed scene has nothing to bake and no change settling: every mesh that can show maps shows current ones. */
  settled(): boolean {
    const run = this.current;
    return !!run && !run.pumping && !run.fieldsInFlight && performance.now() >= run.settleAt
      && run.entries.every(entry => entry.unsupported || (entry.done === entry.wanted && entry.showing === "baked"));
  }

  /** A checked placement of the same local appearance can keep its field results and every graph lease. */
  canMoveMaterialFrame(owner: string, from: [number, number, number]): boolean {
    if (this.pending || !this.settled()) return false;
    const entries = this.current!.entries.filter(({ target }) => target.mesh.userData.source?.objectId === owner);
    return entries.length > 0 && entries.every(({ target }) => target.materialOrigin?.every((value, axis) => value === from[axis]));
  }

  async prepareMaterialMove(owner: string, to: [number, number, number], sources: Map<THREE.Mesh, THREE.BufferGeometry>, current: () => boolean): Promise<(() => void) | undefined> {
    const run = this.current!;
    const placements: { entry: Entry; staged?: THREE.BufferGeometry }[] = [];
    let slice = performance.now();
    for (const entry of run.entries) {
      const { target } = entry;
      if (target.mesh.userData.source?.objectId !== owner) continue;
      let staged: THREE.BufferGeometry | undefined;
      const source = sources.get(target.mesh);
      if (source && entry.display) {
        staged = new THREE.BufferGeometry();
        staged.setAttribute("position", new THREE.BufferAttribute(new Float32Array(target.layout.triangles * 9), 3));
        placeDisplayGeometry(staged, target.layout, to);
        if (entry.material?.vertexColors) {
          staged.userData.tintRotations = entry.display.userData.tintRotations;
          carryTints(source, staged, true);
        }
      }
      placements.push({ entry, staged });
      if (performance.now() - slice >= 4) {
        await new Promise<void>(nextTurn);
        if (!current() || this.current !== run) return;
        slice = performance.now();
      }
    }
    return () => {
      this.restart(run);
      for (const { entry, staged } of placements) {
        entry.target.materialOrigin = to;
        (entry.target.shader.userData.programUniforms.msMaterialOrigin.value as THREE.Vector3).fromArray(to);
        if (staged) {
          const display = entry.display!;
          commitPositions(display, staged);
          if (staged.hasAttribute("color")) {
            const colors = display.getAttribute("color");
            colors.array.set(staged.getAttribute("color").array);
            colors.needsUpdate = true;
          }
          display.userData.tintRotations = staged.userData.tintRotations;
        }
        if (entry.maps) {
          run.totals.reused++;
          run.totals.nodesReused += entry.maps.nodes.nodes.size;
        }
      }
      this.report(run);
    };
  }

  /**
   * Gives a mesh of the displayed scene another per-pixel look: the same program in another form (one that draws
   * faster, compiled behind the scene), so its picture is the same. `receiver` holds the new look's own receiver
   * uniforms, which the mesh's bakes read from then on (the look they came from is the caller's to dispose). The mesh
   * shows the new look at once if it is showing the old one. Returns the look replaced, or undefined when nothing was
   * done: the mesh is not one this scene bakes, or a bake is under way with the old look's uniforms (ask again later).
   */
  replaceShader(mesh: THREE.Mesh, shader: THREE.Material, receiver: Uniforms): THREE.Material | undefined {
    const run = this.current;
    if (!run || run.closed || run.pumping) return undefined;
    const entry = run.entries.find(candidate => candidate.target.mesh === mesh);
    if (!entry || entry.unsupported) return undefined;
    const replaced = entry.target.shader;
    entry.target.shader = shader;
    Object.assign(entry.target.uniforms, receiver);
    if (entry.showing === "shader" && run.attached) {
      mesh.material = shader;
      mesh.userData.liveOperations = shader.userData.liveOperations;
    }
    return replaced;
  }

  /**
   * A material's values changed: its meshes go back to the per-pixel look at once (which follows the change through its
   * uniforms; while those looks still compile, the maps stay) and are baked again when no further change arrives for a
   * moment.
   */
  invalidate(material: string): void {
    const run = this.current;
    if (!run) return;
    let any = false;
    let waitingForFirstLook = !run.shaderReady && !run.fieldsInFlight;
    let changedTexels = 0;
    for (const entry of run.entries) {
      if (entry.target.material !== material) {
        if (!entry.unsupported && entry.done !== entry.wanted) waitingForFirstLook = false;
        continue;
      }
      changedTexels += entry.target.layout.width * entry.target.layout.height;
      if (!entry.maps || entry.target.stack || (entry.requiredFields.length && entry.fieldsKey !== this.fieldsKey(entry))) waitingForFirstLook = false;
      entry.wanted++;
      if (run.shaderReady) this.showShader(run, entry);
      any = true;
    }
    if (!any) return;
    run.fieldsDirty = true;
    if (run.entries.every(entry => entry.unsupported || entry.done === entry.wanted || entry.target.material === material)) this.restart(run);
    // If the per-pixel shaders are still compiling, a small, already resident atlas
    // can show the edit on the next turn. A large or field-dependent bake still settles.
    const delay = waitingForFirstLook && changedTexels <= 512 * 512 ? 0 : SETTLE_MS;
    run.settleAt = performance.now() + delay;
    clearTimeout(run.timer);
    run.timer = setTimeout(() => void this.pump(run), delay ? delay + 1 : 0);
    this.report(run);
    this.host.draw();
  }

  /** Counts the changes of each external plane's source (`planesChanged`); part of what a mesh's CPU fields are keyed by. */
  private readonly planeEpochs = new Map<string, number>();

  /**
   * The source of some external planes changed (the sun moved: `shadow`): the CPU fields that read them are asked for
   * again and the meshes that show them are baked again, at once. Only the textures whose fields changed are drawn; a
   * material that reads none of the planes is not touched. Returns the number of meshes asked again.
   */
  planesChanged(names: string[]): number {
    for (const name of names) this.planeEpochs.set(name, (this.planeEpochs.get(name) ?? 0) + 1);
    const run = this.current;
    if (!run) return 0;
    let asked = 0;
    for (const entry of run.entries) {
      if (entry.unsupported || !entry.requiredFields.some(wanted => wanted.field.planes?.some(plane => names.includes(plane)))) continue;
      entry.wanted++; entry.keepShown = true;
      asked++;
    }
    if (!asked) return 0;
    run.fieldsDirty = true;
    if (run.entries.every(entry => entry.unsupported || entry.done === entry.wanted || entry.keepShown)) this.restart(run);
    this.report(run);
    void this.pump(run);
    return asked;
  }

  private restart(run: Run): void {
    run.details = [];
    run.started = performance.now();
    run.totals = { ...NO_TOTALS };
  }

  /** Bakes every mesh again (after a restored context). */
  rebake(): void {
    const run = this.current;
    if (!run) return;
    for (const entry of run.entries) { entry.wanted++; if (entry.unsupported === "the WebGL context is lost") entry.unsupported = undefined; }
    this.restart(run);
    void this.pump(run);
  }

  /** The context went away with every map: meshes show their per-pixel look and nothing baked is kept. */
  lost(): void {
    this.discard();
    const run = this.current;
    this.placeholders = undefined;
    if (!run) return;
    // The graph forgot its nodes with the context; nothing is left to release.
    for (const entry of run.entries) { this.showShader(run, entry); entry.maps = undefined; entry.done = 0; }
    run.heldNodes.clear();
    run.heldBytes = 0;
    this.report(run);
  }

  /** Puts every displayed mesh back on its per-pixel look and releases the baked looks; complete maps stay for a later scene. */
  reset(): void {
    const run = this.current;
    if (!run) return;
    this.current = undefined;
    for (const entry of run.entries) {
      this.showShader(run, entry);
      delete entry.target.mesh.userData.sourceGeometry;
    }
    this.close(run);
  }

  private close(run: Run): void {
    run.closed = true;
    clearTimeout(run.timer);
    for (const entry of run.entries) {
      this.release(entry);
      if (entry.material) this.host.dropped?.(entry.material);
      entry.material?.dispose(); entry.display?.dispose(); entry.bake?.dispose();
    }
    run.heldNodes.clear();
    run.heldBytes = 0;
    run.idle?.();
  }

  dispose(): void {
    this.closed = true;
    this.discard();
    this.reset();
    // Nodes without a user stay with the baker's graph, which frees them when the baker is disposed.
    this.placeholders?.color.dispose(); this.placeholders?.data.dispose();
  }

  private showShader(run: Run, entry: Entry): void {
    if (entry.showing === "shader") return;
    entry.showing = "shader";
    if (!run.attached) return;
    const mesh = entry.target.mesh;
    mesh.geometry = entry.shaderGeometry;
    mesh.material = entry.target.shader;
    mesh.userData.liveOperations = entry.target.shader.userData.liveOperations;
    if (run.backend === "webgpu") this.host.shown?.(mesh, "shader", entry.target.shader);
  }

  /** Puts an entry's baked look on its mesh. */
  private display(run: Run, entry: Entry): void {
    const mesh = entry.target.mesh;
    mesh.geometry = entry.display!;
    mesh.material = entry.material!;
    mesh.userData.liveOperations = entry.material!.userData.liveOperations;
    entry.showing = "baked";
    if (run.backend === "webgpu") this.host.shown?.(mesh, "baked", entry.material!);
  }

  /** Gives up an entry's maps: complete nodes wait in the graph for another user, others are freed. */
  private release(entry: Entry): void {
    const maps = entry.maps;
    if (!maps) return;
    entry.maps = undefined;
    this.host.baker().releaseAtlasMaps(maps);
  }

  /** Count each GPU texture once across meshes and across output slots of the same mesh. */
  private countMaps(run: Run, maps: AtlasMaps | undefined, change: 1 | -1): void {
    if (!maps) return;
    for (const node of maps.nodes.nodes.values()) {
      const count = run.heldNodes.get(node) ?? 0;
      if (count + change === 0) {
        run.heldNodes.delete(node);
        run.heldBytes -= node.bytes;
      } else {
        run.heldNodes.set(node, count + change);
        if (!count) run.heldBytes += node.bytes;
      }
    }
  }

  private report(run: Run, flush = false): void {
    if (run !== this.current) return;
    const pending = run.entries.filter(entry => !entry.unsupported && (entry.done !== entry.wanted || entry.showing !== "baked"));
    // Every completed mesh is immediately available to a camera/input frame. When
    // the viewport is stationary, draw intermediate map changes together so full
    // scene renders do not compete with the atlas draws. Flush the last change now.
    if (run.mapsChanged && (flush || !pending.length || performance.now() >= run.nextMapDraw)) {
      run.nextMapDraw = performance.now() + 80;
      run.mapsChanged = false;
      this.host.draw();
    }
    this.host.report({
      state: pending.length ? "baking" : "baked", meshes: run.entries.length,
      baked: run.entries.filter(entry => entry.showing === "baked").length,
      unsupported: Object.fromEntries(run.entries.filter(entry => entry.unsupported).map(entry => [entry.target.mesh.name, entry.unsupported!])),
      ms: Math.round(performance.now() - run.started), ...run.totals,
      compileMs: Math.round(run.totals.compileMs), drawMs: +run.totals.drawMs.toFixed(1), fieldMs: Math.round(run.totals.fieldMs),
      bytes: run.heldBytes, graph: this.host.baker().graph.stats(), shaderReady: run.shaderReady, details: run.details,
      atlases: Object.fromEntries(run.entries.map(entry => [entry.target.mesh.name, `${entry.target.layout.width}x${entry.target.layout.height}`])),
      ...(run.entries.some(entry => entry.target.stack) ? { layers: { meshes: run.entries.filter(entry => entry.target.stack && !entry.unsupported).length, perPixel: "base only" as const } } : {}),
    });
  }

  /** What an entry's CPU fields depend on: the values of the parameters they read (seed, source and layout are the run's). */
  private fieldsKey(entry: Entry): string {
    const wanted = entry.requiredFields;
    const values: unknown[] = [];
    // The base's fields as they always were keyed; a layer's after them, by the layer.
    for (const { shading, uniforms, prefix } of [{ shading: entry.target.shading, uniforms: entry.target.uniforms, prefix: "" },
      ...(entry.target.stack?.layers ?? []).map(layer => ({ shading: layer.shading, uniforms: layer.uniforms, prefix: `${layer.id}/` }))]) {
      const names = new Set(wanted.filter(item => item.shading === shading).flatMap(item => item.field.parameters));
      values.push(...shading.shader.parameters.filter(parameter => names.has(parameter.name)).map(parameter => [`${prefix}${parameter.name}`, uniforms[parameter.uniform]?.value]));
    }
    // And the state of the external planes they read (`planesChanged`).
    const planes = [...new Set(wanted.flatMap(item => item.field.planes ?? []))].sort();
    return JSON.stringify(planes.length ? [values, planes.map(plane => [plane, this.planeEpochs.get(plane) ?? 0])] : values);
  }

  /** Asks the CPU for the fields of every hybrid entry that lacks current ones; the entries are baked when they arrive. */
  private async fetchFields(run: Run): Promise<void> {
    if (run.fieldsInFlight || !run.fieldsDirty || !run.fields) return;
    run.fieldsDirty = false;
    const needy = run.entries.filter(entry => !entry.unsupported && entry.requiredFields.length && entry.fieldsKey !== this.fieldsKey(entry));
    if (!needy.length) return;
    run.fieldsInFlight = true;
    const keys = new Map(needy.map(entry => [entry, this.fieldsKey(entry)]));
    const started = performance.now();
    try {
      const baked = await run.fields(needy.map(entry => ({ mesh: entry.target.fieldsId ?? entry.target.mesh.name,
        names: entry.requiredFields.map(wanted => wanted.request), planes: entry.requiredFields.map(wanted => wanted.field.planes ?? []) })));
      if (run.closed) return;
      if (!baked) {
        // Superseded by a newer request of the page; asked again, a few times at most.
        if (++run.fieldRetries > 3) for (const entry of needy) entry.unsupported = "the CPU field bake was cancelled";
        else run.fieldsDirty = true;
        return;
      }
      run.fieldRetries = 0;
      run.totals.fieldMs += performance.now() - started;
      for (const entry of needy) {
        const found = baked.get(entry.target.fieldsId ?? entry.target.mesh.name);
        const wanted = entry.requiredFields;
        const { width, height } = entry.target.layout;
        if (found && "error" in found) {
          entry.unsupported = `the CPU field bake failed: ${found.error}`;
          continue;
        }
        if (!found || found.fields.length !== wanted.length || found.width !== width || found.height !== height) {
          entry.unsupported = "the CPU field bake did not match the receiver's atlas";
          continue;
        }
        const key = keys.get(entry)!;
        // A CPU field is a sampled RGBA texture. Its bytes and dimensions define the GPU input across receivers and revisions.
        entry.fields = Object.fromEntries(await Promise.all(wanted.map(async (item, index) => {
          const rgba = found.fields[index];
          let identity = this.fieldIdentities.get(rgba);
          if (!identity) {
            const bytes = new Uint8Array(rgba.buffer, rgba.byteOffset, rgba.byteLength);
            identity = imageIdentity(bytes.buffer instanceof ArrayBuffer ? bytes as Uint8Array<ArrayBuffer> : bytes.slice());
            this.fieldIdentities.set(rgba, identity);
          }
          return [item.slot, { id: `${width}x${height}:${await identity}`, width, height, rgba }];
        })));
        if (run.closed) return;
        entry.fieldsKey = key;
      }
    } catch (error) {
      if (run.closed) return;
      for (const entry of needy) entry.unsupported = `the CPU field bake failed: ${error instanceof Error ? error.message : String(error)}`;
    } finally {
      if (!run.closed) { run.fieldsInFlight = false; void this.pump(run); }
    }
  }

  /** Bakes what is out of date, one mesh at a time, until nothing is. */
  private async pump(run: Run): Promise<void> {
    if (run.pumping || run.closed || this.closed) return;
    run.pumping = true;
    const baker = this.host.baker();
    let sliceStarted = performance.now();
    try {
      for (;;) {
        if (run.closed) return;
        // A change still settling is not baked: its next value would only bake again.
        if (performance.now() < run.settleAt) return;
        void this.fetchFields(run);
        const ready = (entry: Entry) => !entry.unsupported && entry.done !== entry.wanted
          && (!entry.requiredFields.length || entry.fieldsKey === this.fieldsKey(entry));
        const entry = run.entries.find(ready);
        if (!entry) return;
        const version = entry.wanted;
        try {
          await this.bake(run, entry, () => !run.closed && version === entry.wanted && (!run.attached || this.host.displayed(entry.target.mesh)));
        } catch (error) {
          if (run.closed) return;
          entry.unsupported = error instanceof Error ? error.message : String(error);
          this.showShader(run, entry);
        }
        if (run.closed) return;
        // Nothing changed and still not shown (the context went away under it): it is not tried in a loop.
        if (version === entry.wanted && entry.done !== version && !entry.unsupported) {
          entry.unsupported = baker.unavailable() ?? "the bake was interrupted";
          this.showShader(run, entry);
        }
        // Cache hits and small receivers can complete in a stream of microtasks. Give input and painting
        // an event-loop turn, and publish one progress snapshot for the whole slice of work.
        if (performance.now() - sliceStarted >= 8) {
          if (performance.now() >= run.nextMapDraw) this.report(run);
          await new Promise<void>(nextTurn);
          sliceStarted = performance.now();
        }
      }
    } finally {
      run.pumping = false;
      if (!run.closed) { this.report(run, true); if (!run.fieldsInFlight) run.idle?.(); }
    }
  }

  private async bake(run: Run, entry: Entry, current: () => boolean): Promise<void> {
    const baker = this.host.baker();
    const { target, program } = entry;
    const version = entry.wanted;
    // Every node a texture already holds (on this mesh, on another mesh, or kept from before) is taken as it is. The
    // others are drawn: over this mesh's own textures where only it holds them, unless they are on screen with no
    // per-pixel look to show meanwhile; into new textures otherwise, which replace the old ones when all are complete.
    const onScreen = run.attached && entry.showing === "baked" && (!run.shaderReady || entry.keepShown === true);
    // An unchanged receiver can find its entire graph resident. Tessellate its chart
    // rectangles only if an operation actually draws, including a later parameter edit.
    const input = { layout: target.layout, get geometry() { return entry.bake ??= bakeGeometry(target.layout); },
      extent: target.extent, receiver: target.receiver, program, normalMap: target.normalMap };
    const options = {
      fields: entry.fields, current, inPlace: !onScreen,
      allocate: (bytes: number) => {
        if (run.heldBytes + bytes > this.host.baker().sceneAllowance) throw new Error("the scene's baked maps would exceed the preview's memory allowance");
      },
      beforeOverwrite: () => this.showShader(run, entry),
    };
    // A layered slot is composed from its planes; any other mesh is baked from its one program.
    const baked = target.stack ? await baker.bakeStack(target.shading, target.uniforms, target.stack, input, entry.maps, options)
      : await baker.bakeAtlas(target.shading, target.uniforms, input, entry.maps, options);
    if (!baked) return;
    // The bake released the maps it replaced. A run closed meanwhile has no use for the new ones.
    if (run.closed) { baker.releaseAtlasMaps(baked.maps); return; }
    const { maps, timings } = baked;
    this.countMaps(run, entry.maps, -1);
    this.countMaps(run, maps, 1);
    entry.maps = maps;
    run.totals.nodesDrawn += timings.drawn.length; run.totals.nodesReused += timings.reused;
    if (timings.drawn.length) {
      run.totals.compileMs += timings.compile; run.totals.drawMs += timings.total - timings.compile; run.totals.drawn++;
      run.details.push(`${target.mesh.name.replace(/^.*node\/(\d+).*$/, "$1")}:${target.material} c${Math.round(timings.compile)} e${timings.evaluate.toFixed(1)} n${timings.normals.toFixed(1)} m${timings.mips.toFixed(1)} d${timings.drawn.length} r${timings.reused}${target.stack ? ` [${timings.drawn.join(" ")}]` : ""}`);
    } else run.totals.reused++;
    if (!current()) return;
    // The material is compiled before its mesh shows it, so the switch does not stall a frame.
    await run.materials;
    if (!current() || entry.maps !== maps || !baker.atlasMapsComplete(maps)) return;
    if (run.backend === "webgpu" && this.host.bakedLook) {
      const made = await this.host.bakedLook(target.mesh, maps, entry.material!, entry.display!, program, target.uniforms,
        () => current() && entry.maps === maps && baker.atlasMapsComplete(maps));
      if (typeof made === "object") {
        // The mesh keeps the look that evaluates the program per pixel, as one the device cannot bake does.
        entry.unsupported = made.unsupported;
        this.report(run);
        return;
      }
      if (!made || !current() || entry.maps !== maps) return;
    }
    this.show(entry);
    entry.done = version; entry.keepShown = false;
    if (run.attached) { this.display(run, entry); run.mapsChanged = true; }
  }

  private standIns(): { color: THREE.Texture; data: THREE.Texture } {
    if (this.placeholders) return this.placeholders;
    const make = (colorSpace: THREE.ColorSpace) => {
      const texture = new THREE.DataTexture(new Uint8Array([128, 128, 255, 255]), 1, 1, THREE.RGBAFormat, THREE.UnsignedByteType);
      texture.colorSpace = colorSpace;
      texture.needsUpdate = true;
      return texture;
    };
    return this.placeholders = { color: make(THREE.SRGBColorSpace), data: make(THREE.NoColorSpace) };
  }

  /**
   * The standard material of an entry's baked look, on stand-in maps: what its program is compiled from depends on
   * which maps it has, never on the maps' texels.
   */
  private material(entry: Entry): THREE.MeshStandardMaterial {
    const { program } = entry;
    const standIn = this.standIns();
    const material = new THREE.MeshStandardMaterial({ color: 0xffffff });
    this.host.style(material);
    material.side = THREE.DoubleSide;
    material.roughness = 1; material.metalness = 1;
    material.map = standIn.color;
    material.normalMap = standIn.data;
    material.roughnessMap = material.metalnessMap = standIn.data;
    if (program.attachments.includes("emissive")) { material.emissiveMap = standIn.data; material.emissive.set(0xffffff); }
    // A cutout program's opacity is in its base color map's alpha: the look is drawn where it reaches the cutoff.
    // (Its map's mips keep thin strokes: `GpuBaker.preserveCoverage`.)
    if (program.cutout !== undefined) { material.alphaTest = program.cutout; material.alphaToCoverage = true; }
    // A program with an opacity of its own (glass) is drawn blended over what stands behind it, after the opaque meshes.
    if (program.blend) { material.transparent = true; material.depthWrite = false; }
    // WebGL draws the baked maps as plain PBR; live operations draw on WebGPU.
    material.userData.liveOperations = [];
    return material;
  }

  /** Points an entry's baked-look material at its maps. Textures only: the program stays the one compiled on stand-ins. */
  private show(entry: Entry): void {
    const maps = entry.maps!;
    const material = entry.material!;
    material.map = maps.baseColor;
    material.normalMap = maps.normal;
    material.roughnessMap = material.metalnessMap = maps.properties;
    if (maps.emissive) material.emissiveMap = maps.emissive;
  }
}
