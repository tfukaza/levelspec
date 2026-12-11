# Screen effects, thin-feature antialiasing and a softer edge glint (2026-11-27)

The goal is a WebGPU image where thin features and edge glints look smooth to the eye: no
broken, dotted, crawling or flickering lines. Exact width and peak brightness may be traded
for that. Every feature here ships on WebGPU, the primary renderer (three r186). WebGL keeps
today's behaviour and must keep loading the same published scenes (see "WebGL fallback").

## What goes wrong today

- **FXAA runs on top of MSAA.** `gpu.antialiasing: "msaa"` sets `displayAA`, so the display
  stage (`webgpu-display-filter.ts`) runs FXAA on the resolved image. FXAA's subpixel step
  erodes features that MSAA had already drawn correctly.
- **The phone tiers have no AA** (`none` in very-low, low, phone-cellular, phone-wifi) and
  render at down to 0.6 scale.
- **The edge glint is a hard, narrow lobe** (`webgpu-edge-glint.ts`): exponent up to 36, a
  fixed `smoothstep` band in normal space and a hard-edged mask. It reads as a ruled line up
  close and breaks into crawling dots at a distance. MSAA does not help, because it shades
  once per pixel.
- **Bright highlights are resolved in linear HDR.** The pass resolves MSAA before
  `renderOutput`, so one very bright glint sample dominates the pixel and re-jags the edge.

## Design

### Screen layers: masks from materials

A screen layer is a named per-pixel scene-pass output that materials may write and stages
may read. It generalises `WebGpuPost.addOutput`.

```ts
post.layer("glint", { type: "vec3", clear: 0 });       // HDR glint light
post.layer("keepSharp", { type: "float", clear: 0 });  // pixels the AA filter must not blur

// in a patch, through a new Dressing.layer:
dress({ layer }) { layer("glint", light); layer("keepSharp", mask); }
```

- The dresser collects a material's layer writes into its `mrtNode`. The pass's MRT supplies
  the clear value for materials that write nothing.
- A stage reads a layer with `scene.getTextureNode(name)`. Reading an undeclared layer fails
  at build time with the layer and stage names.
- Layers exist only while an enabled effect declares them. Each one costs a full-size target,
  multiplied by the MSAA sample count, so formats stay as narrow as the data allows.
- Transparent surfaces overwrite layer values behind them. That is acceptable for glints and
  AA masks; a future mask that needs otherwise must say so.

### Screen effects: one pluggable unit

```ts
interface ScreenEffect {
  name: string;
  layers?: Record<string, LayerSpec>;
  hdr?: PostStage;                       // linear colour, before tone mapping
  display?: PostStage;                   // tone-mapped, encoded colour
  samples?: 1 | 4;                       // a request for the scene pass; the highest wins
  uniforms?: Record<string, UniformNode>;
}
post.use(effect); post.remove(name);
```

- Enabling or removing an effect rebuilds the pipeline once. Tuning changes uniforms only.
- The scene pass's sample count is set explicitly from the effects (`pass(..., { samples })`);
  it never inherits the renderer's `antialias: true`.
- Existing stages become effects: the display filter (FXAA and the edge blur), the sun edge
  light and concrete tag (`webgpu-world-resolve.ts`), and the paint looks' HDR stages.
- Effects are selected from the graphics profile and the URL query, as today's toggles are.

### Antialiasing modes

`gpu.antialiasing` gains `smooth`. The existing values keep their meaning so Medium's look is
unchanged:

| Mode | Scene samples | Display stage | Material terms |
|---|---|---|---|
| `none` | 1 | none | off |
| `display` | 1 | FXAA (or the edge blur) | off |
| `msaa` | 4 | FXAA, as today | off |
| `smooth` | 4, or 1 where measured too costly | line-keeping filter | specular AA, width floor |

`?aa=` takes the mode names, alongside the existing `aa=off`. Which tiers use `smooth` is
decided from measurements (phase 0); Low, Very Low and the phone tiers may switch freely,
Medium only with approval.

### The edge glint

Three new `edgeGlint` arguments, all defaulting to 0 so existing materials look the same:

- `softness`: widens the band transition and samples the mask at a mip bias, so the border
  fades instead of stopping.
- `halo`: splits the lobe into a sharp core and a wide, low tail with the same total energy.
- `breakup`: low-frequency noise along the edge that varies strength and width slightly,
  so the glint reads as a stroke, not a ruled line.

Pixel-footprint terms, on in `smooth` through a shared uniform:

- **Geometric specular AA** (Tokuyoshi and Kaplanyan): lower the lobe exponent from the
  normal's screen-space variation (`fwidth(normalView)`) until the lobe covers about a pixel,
  and scale the gain by `(n′+2)/(n+2)` so the energy is kept.
- **Band floor:** widen `feather` by `fwidth(dot(normal, halfDir))`.
- **Highlight compression:** compress the glint (`x/(1+x)` style) before it is added, so one
  sample cannot dominate the MSAA resolve.

The glint patch accumulates its per-light contribution in a variable as well as in
`directSpecular`, so it can write the total to the `glint` layer once.

### Effect: glint blur

Optional, off by default. The glint writes its light to `glint`, either `split` (removed from
the main colour) or `copy` (kept in it). An HDR stage downsamples the layer to half
resolution, blurs it with three's separable `gaussianBlur`, and adds it back, mixed with the
sharp glint by a `blur` uniform. It also writes `keepSharp` so the AA filter does not blur the
glint a second time.

### Effect: line-keeping AA filter

Replaces FXAA in `smooth`. A conservative edge filter in the spirit of CMAA2, written as a
two- or three-tap fragment stage like the existing edge blur: it blends along detected edges
only, never thins a feature narrower than two pixels, and skips `keepSharp` pixels.

### Thin geometry: width floor, coverage fade, dissolve

Last, because it needs to know which meshes are thin and how thin (a published per-part
width or a thin-feature flag from ItemSpec). Mechanism, all in WebGPU:

- A `positionNode` widens thin parts to at least one pixel, from a uniform pixel size.
- The colour fades by true width over drawn width, through alpha-to-coverage with 4 samples
  (`alphaToCoverage` is only enabled when samples > 1). With 1 sample, an ordered dither
  that the line-keeping filter smooths.
- Below a fraction of a pixel, the part dissolves into the surface behind it.
- The same parts write `keepSharp`.

## Order

0. **Baseline.** The washroom on WebGPU on a real GPU through `published-webgpu-browser.mjs`
   with `WEBGPU_WASHROOM` (baked washroom GLB). The rusted pipe and duct use
   `kowloon-rusted-steel`, which carries the edge glint. Capture a still and a short camera
   move, and time `none`, `display` and `msaa`. The iPhone 17 Pro cost of 4x MSAA and of each
   layer needs a run on the device.
1. **Screen layers and `ScreenEffect`** in `WebGpuPost` and the dresser; move the existing
   stages to effects. No visual change.
2. **`smooth` mode** with explicit samples and FXAA dropped over MSAA; profile and query
   plumbing.
3. **Glint arguments** `softness`, `halo`, `breakup`: the MaterialSpec catalog
   (`crates/engine/src/materialspec/catalog/library.rs`), the WebGPU patch, and acceptance on
   WebGL (below). Then the pixel-footprint terms.
4. **Glint layer and blur effect.**
5. **Line-keeping AA filter** reading `keepSharp`.
6. **Thin geometry**, once the thin-part data is designed.

Each phase is checked in the washroom, still and moving, and timed with the effect on and
off.

## Tests

Behaviour, not captures:

- A stage reading an undeclared layer fails with its name; a material that writes nothing
  reads the clear value.
- Enabling an effect rebuilds once; changing its uniforms does not rebuild.
- The scene pass's sample count follows the effects, not the renderer flag.
- `msaa` still runs FXAA; `smooth` does not.
- A glint with the new arguments at 0 matches the current glint; with the footprint terms on,
  its integrated energy over a sweep of normals stays within a tolerance.
- Profile validation accepts `smooth` and rejects unknown modes.

## WebGL fallback

- `materialEdgeGlint` (`adapters/three/src/edgeGlint.ts`) rejects unknown argument names,
  which would drop the whole glint on WebGL. Add the new names to `edgeDefaults` so WebGL
  accepts and ignores them, keeping today's sharp glint.
- WebGL runs the same line-preserving display stencil with MSAA. The optional
  `keepSharp` attachment is specific to the WebGPU screen graph.

## Not doing

- Full TAA: it blurs and ghosts, against "smooth to the eye".
- A compute-shader CMAA2 port: a fragment stage fits the pipeline and is fast enough.
