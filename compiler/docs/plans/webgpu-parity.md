# WebGPU parity for published WorldSpec scenes (2026-11-26)

WebGPU is the primary-renderer target. The published-scene controller uses
`webGpuSceneProfile` (`adapters/three/src/webgpu/lighting.ts`) to detect unsupported
features before loading a WorldSpec scene on WebGPU. Studio can still show the
portable version on a genuine WebGPU device. The inventory started with Three r186.

## How the gate works

`webGpuSceneProfile` runs its checks in order and stops at the first match. The caller is
`editor/native-webgpu.ts`. Only `renderer=auto` falls back; `renderer=webgpu` forces WebGPU.

Two facts change the order of the work:

- **WebGL binds WorldSpec extras only on WorldSpec scenes.** `attachWorldSpecScene` returns early
  unless `extras.worldSpec === true`. Nothing that reads published GLBs runs
  `materialSpec.program` or `shading: "painted"`; only the packet renderer does. So the
  MaterialSpec program and painted checks cost WebGPU without giving parity, and can go.
- **The `worldSpec` flag check covers much more than outlines.** `bindScene.ts` applies
  material patches that have no gate of their own: metal sky, rims, specular bands, satin,
  concrete alpha tag, foliage crown normals, shop finishes, display glass, instance roles,
  outline specular, single-pass glazing and `styleWorldShadows`. Removing the flag check before
  these are ported degrades them silently.

## What the industrial courtyard uses

`generated/demos/stoa-industrial-windows/stoa-industrial-windows-native.glb`:

- **`worldSpecRender`:** `effects: ["displayAntialiasing"]`, no outlines, no bloom.
- **Lighting:** a complete static bake; 7 reflection probes; an illustration sun shadow;
  `castShadowFilter: "painted"`.
- **Material patches (out of 2274 materials):**
  - live reflection probes: 689
  - virtual sky: 170
  - edge glint: 152
  - `materialSpecEdge`: 45
  - shade colour, painted diffuse, painted reflection and specular bands: 66 each
  - concrete tag: 53

It does not use programs, painted shading, normal frames, screen arris, concrete detail,
finishes or lawn.

## Blockers

Each entry: what it draws, how WebGL does it, and how to port it.

| | Feature | WebGL mechanism | WebGPU port | Courtyard |
|---|---|---|---|---|
| A | `worldSpecRender` resolve. Outlines, bloom, sun edge light, shop wash, lawn blend, horizon AO, FXAA. | HalfFloat MSAA target with depth; full-screen resolve that tone-maps mid-shader; masks packed into alpha above 1. | A `RenderPipeline` with a scene `pass()` and an MRT mask (`material.mrtNode`); a TSL resolve with manual `renderOutput()`; `FXAANode`. WebGPU does not resolve MSAA depth, so this needs a design. | FXAA, edge light, concrete tag |
| B | Concrete detail | `onBeforeCompile` grain, `textureGrad` | `colorNode` plus `texture().grad()` | no |
| C | Edge finishes | Derivative bump, its own sun `getShadow` | `normalNode`/`roughnessNode`, sun visibility outside the light loop | no |
| D | Painted lawn | Vertex billboards, constant-alpha blend | `positionNode` from instanced attributes, MRT mask | no |
| E | Probe bounce (no complete bake) | `sampler3D`, added before `opaque_fragment` | One RGBA16F upload supplies smooth bounce, strokes, fine pigment and the optional edge-aware filter. Material edge reflectance uses the same irradiance as its receiver. | Courtyard carries an atlas |
| F | Reflection probes | `sampler2DArray`, box projection, replaces `indirectSpecular` | Lighting model `indirect()` with `uniformArray` and an array texture; check array mip generation | **yes** |
| G2 | Virtual sky, edge glint | `aomap_fragment`, a redefined `RE_Direct` | Lighting model `direct()`/`indirect()`, equirect sampling | yes |
| G3 | `materialSpecEdge` | Its own `getShadow` before the light loop | Needs sun visibility outside the loop | yes |
| G4 | Normal frame | Scales normal-map V | `normalMap` with modified UV | no |
| G5 | Shade colour | Part of `styleWorldShadows` | With K | yes |
| G6 | Screen arris | Roughness map, viewport ratio | `roughnessNode` plus a renderer uniform | no |
| H | Painted cast filter | Regex over three's shadow lines | `light.shadow.filterNode`. WGSL uniformity forbids compare sampling after the early return. Directional lights first. `standard` is an accepted interim look. | yes |
| I | Ambient occlusion | Horizon AO in the resolve; GTAO composer on non-world scenes | TSL post pass; `GTAONode` | no (baked) |
| J | Contours (non-world) | Post pass on depth and normals | TSL post with normals in MRT | no |
| K | Illustration sun shadow | Regex rewrite of `lights_fragment_begin` and `opaque_fragment` | A `DirectionalLightNode` subclass that publishes shadowed and unshadowed colour to properties; lighting model for wrap and form | **yes** |
| L | Diagnostics (`ao`, `contours`, `edgeboost`, `edgeblur`, `paintedspots`) | Per feature above | `paintedspots` is likely cheap (`light.map`) | no |

Performance-only WebGL infrastructure can stay WebGL-only: glazing single-pass,
program sort, texture channel narrowing, warm-up.

## Shared infrastructure

1. **A node-material dresser** equivalent to `bindScene`. Convert each material once with
   `renderer.library.fromMaterial`. Compose patches through explicit extension points:
   - surface nodes;
   - a `PhysicalLightingModel` subclass with `direct`, `indirect` and `finish` hook lists;
   - a `setupLighting` wrap for final colour;
   - `mrtNode` for masks.

   Up to about 12 patches stack on one material. Drive variants by uniforms to limit the
   number of pipelines: CPU draw preparation was already 23.6 ms per frame on WebGPU.
2. **Sun shadow access in TSL.** Inside the light loop, through the custom sun node (K).
   Outside it, through a helper that samples the shadow depth texture through `shadow.matrix`,
   or a property the sun node publishes. Three r186 removed PCFSoft, which non-world WebGL
   scenes use.
3. **A post pipeline:** `RenderPipeline` and `PassNode`, with MRT, layers and override
   materials.
4. **Texture repacks:** RGB volumes to RGBA16F or RGB9E5.

## Order

1. Check the gate per feature. Drop the program and painted-shading checks. **Done 2026-11-26:**
   `missing` lists every feature by name, each port deletes its own entry, and only what the
   WebGL binder applies counts. The courtyard lists: illustration sun shadow, painted
   cast-shadow filter, `displayAntialiasing`, reflection probes, `materialSpecEdge`, concrete
   coverage tag, `virtualSky`, `edgeGlint`, painted reflection and specular bands.
2. Build the dresser, the sun shadow access and the post pipeline. **Done 2026-11-26:**
   - `adapters/three/src/webgpu/dresser.ts`: `WebGpuDresser` takes `Patch`es (applies per
     material and mesh) and builds one node material per source and patch set, with `direct`,
     `indirect` (`replace` before the model's step, or `after`), `finish` and `output` hooks.
     Static lighting is its first patch.
   - The sun is a `WorldSun`. Its node gives `direct` hooks `unshadowedColor` and `visibility`
     (runtime shadow times the baked mask in `sunMasks`). Lights run before the indirect step,
     so a patch that needs the sun outside the loop stores it from a `direct` hook in a var
     its `indirect` or `finish` hook reads.
   - `adapters/three/src/core/post.webgpu.ts`: `WebGpuPost` with `hdr` and `display` stages and
     MRT outputs. With no stages the scene draws straight to the canvas. The first display
     stage is `displayAntialiasing` in `core/displayFilter.webgpu.ts` (FXAA or the edge blur,
     as `CityEdgeBlur`), so A's FXAA is done.
   - **Post ownership:** each graph owns the scene pass, display-stage targets and final
     pipeline. Stage changes and invalidation release the previous graph. A failed build
     releases the allocations it made. Three r186's pipeline only disposes its quad material.
3. K, the illustration sun shadow, with shade colour and painted diffuse. **Done 2026-11-26**
   (`webgpu/illustrationShadow.ts`) for WorldSpec scenes; illustrated grass stays on WebGL.
   Courtyard with `castshadowfilter=standard`: the shaded wall reads 173 on WebGPU against
   172–174 on WebGL (152 before). Open differences, also present with `shadowstyle=plain` and
   bounce off, so not from K: the sunlit back-wall panel is brighter on WebGL (227 against
   190) and shows the cables' cast shadows more strongly. Recheck after G2.
4. F, reflection probes. **Done 2026-11-26** (`webgpu/reflectionProbes.ts`): authored local
   probes and box or masonry surfaces, from the same CPU-built field texture; three generates
   the array's mips per layer. The edge glint strengthens local probes, and the worktop
   panorama supplies the fallback when no local probe is active. In TSL,
   `cameraWorldMatrix` takes reflected directions from view to world space.
   Courtyard: reflections land where WebGL's do. The glass is about 5 levels darker on WebGPU
   with probes off on both, so that gap is in the base glass shading, not the probes.
5. G2 and G3, plus specular bands and painted reflection. **Done 2026-11-26**
   (`webgpu/worldSpecMaterials.ts`, `webgpu/edgeGlint.ts`): the metal branch (sun rim and
   flash, open-sky rim, painted metal sky with `virtualSky` and painted reflection, `lightFloor`
   rim), specular bands, satin, `materialSpecEdge` with wide and creased edges, and the edge
   glint with its probe gain. Still gated: radial virtual sky, service form, normal frame.
   - The metal branch is wider than `virtualSky`: WebGL applies it to every opaque metallic
     material without a surface record (2178 of the courtyard's 2274). It was the back-wall gap.
   - WebGL's flash and edge catch sample only the runtime shadow map, so with a baked sun mask
     they stay lit inside baked shadow. WebGPU uses the whole visibility (runtime times mask),
     which is the same wherever a runtime map is used.
   - The edge catch changes F90 and specular colour inside the sun's light step, so lights drawn
     before the sun miss it (WebGL changes them before its loop).
   - Courtyard, Medium, standard cast filter: the sample points match WebGL within 1 level
     (sunlit wall 228/227 and 221/221, shaded wall 174/174, floor 92/91); 4.8% of the wall view
     and 2.6% of the floor view differ. What remains is thin lines along the pane edges, where
     the glass edges depth-fight the mullions: they vary between WebGL runs too.
6. The part of A the courtyard uses: FXAA, the edge light (it needs the sun depth texture in
   post) and the concrete tag. **Done 2026-11-26** (`webgpu/worldResolve.ts`):
   - MSAA depth needed no design: r186 keeps a pass's depth multisampled and reads it with
     `textureLoad` at sample 0, as WebGL's depth blit keeps one sample.
   - Concrete writes alpha 1.0625 through `outputNode`, as WebGL; the pass resolves it with the
     colour.
   - The edge light reads the sun's runtime shadow depth (three's `shadow.map`), so it draws only
     with a runtime map, as on WebGL. The map appears during the first frame; the viewer
     rebuilds the stage and draws again at once.
   - Pitfalls: the post uv runs down the screen (WebGL's ran up), WGSL needs the shadow compare
     sample outside any branch, and a post stage that branches must be built inside `Fn`.
   - With a bake loaded, WebGL's world pass turns horizon AO off, so the gate's `!baked` rule
     for AO was right. The gate had missed the edge light, which WebGL's resolve draws whenever
     the edge boost is on (Medium and up) and the sun has a runtime map.
   - Courtyard at Medium, painted filter, edge light on minus off (WebGL's control zeroes only
     the boost: `edgeboost=off` there also skips the HDR resolve): along the upper slab edge the
     mean peak is 2.9 on WebGL and 3.0 on WebGPU, with 30 and 31 of 100 columns lit.
7. H, the painted cast filter (directional first). **Done for the sun 2026-11-26**
   (`webgpu/paintedCast.ts`). The courtyard now opens on WebGPU under `renderer=auto`.
   - The kernel is WGSL (`wgslFn`) with `textureSampleCompareLevel`, so it keeps WebGL's early
     return away from edges; TSL emits only `textureSampleCompare`, which WGSL forbids after a
     non-uniform branch. It is installed as the sun's `shadow.filterNode` on three's PCF base.
   - It works in WebGL's shadow-map convention (rows up) and flips each lookup. Its slope comes
     from the unbiased world position: three adds the normal bias per fragment, so the biased
     coordinate's derivatives carry the normal map. WGSL's `dpdy` runs down, so the brush
     paper negates it to keep WebGL's stroke orientation.
   - In painted illustration mode the sun is a slightly cool key at the same luminance, cast
     shadows take a cool pigment, and concrete piers cast from their front faces, as on WebGL.
   - Shadow parity changes for every WebGPU sun: linear compare filtering (WebGL's PCF map; three
     leaves it nearest), WebGL's bias, normal bias and map roll (rows along the domain's +Y),
     `fitPublishedSun` where an export has bounds (the courtyard has none), and, on world scenes,
     WebGL's caster polygon offset through the shadow material.
   - Shop fixtures (spot lights) followed with the painterly slots; see Painterly effects below.
   - Courtyard, Medium, painted: wall view 4.0% of pixels differ (mean brightness 85.8 against
     86.1), floor view 2.2% (95 against 95.1). The painted band sits where WebGL's does, and the
     blocker search agrees inside cast shadows, but WebGPU's band is about twice as wide and
     bright: its border taps also find false edges on some lit planes, which WebGL's do not.
     Open; plain PCF from the same map is clean, so it is in how the kernel's taps meet the
     map, not the map itself.

After the courtyard: outlines, outline exclusions and bloom, which are the defaults for older
exports; then E, B, C and D.

## Style pass diagnostics

The adapter registers looks by id for each slot in `adapters/three/src/webgpu/paint.ts`.
Authored style settings choose each look, and Studio's **Style diagnostics** menu can override
individual passes with `paint=slot:id`. The profile reader expands older compound links
into explicit pass choices. Studio saves those choices independently. A look installs through the adapter's extension points
(material patches, shadow filters, post stages, the fixtures), and `registerPaintLook` makes a new
one selectable. The gate reports a chosen look WebGPU lacks by the feature name its slot gives,
so each port deletes its own entry.

| Slot | Looks (plain first) | WebGL source | WebGPU |
|---|---|---|---|
| `sunShade` | plain, illustration | `styleWorldShadows` | Illustration on world scenes, including grass fields and their stroke band. |
| `castShadow` | standard, painted | `paintedCastShadow.ts` | sun and spot lights (2026-11-26) |
| `spots` | plain, painted | `PaintedSpotMaps` | done (2026-11-26): `ShopLights.paintPools`, spot `light.map` |
| `bounce` | smooth, painted, off | `worldSpecBounce.ts` | Smooth and painted v2 probes, including filter and pigment options (E). |
| `lawn` | tufts, strokes | `paintedLawn.ts` | Authored stroke layers draw with a neutral band under physical shadows and the shared band under illustration. |
| `shopSurfaces` | off, default, wash, brush, palette | `shopPaint.ts` in the resolve | draws in the shared HDR graph |

- **Painted fixture shadows (2026-11-26).** The courtyard's two wall fixtures are shadow-casting
  spot lights, which WebGL paints too; step 7's gate only looked for them on the Stoa. The WGSL
  kernel is now WebGL's shared `cityPaintPlanar` with orthographic or perspective depth, and
  `shadowFrame` reads the map's metre and depth terms from the shadow matrix rows, which agree
  between the two coordinate systems. Courtyard, Medium, the left fixture's added light: 0.176 on
  WebGL against 0.175 on WebGPU (0.180 with the standard filter), 96.8% of its pixels shared.
- Point lights' cube maps are not ported: published scenes cast no point-light shadows.

### Diffuse probes

The two renderers now share the v2 admission, lobe order, boundary fade and
shader generation. The package keeps the generated GLSL and WGSL beside the
probe decoder, with a Rust check for stale output. The upload adds one half-float
alpha per texel for WebGPU and reuses the original RGB buffer on WebGL. The
WebGPU controller prepares the texture once before it walks base and LOD
materials. The existing `gi=off` and strength overrides apply, and a matching
complete atlas owns the diffuse transport. Malformed optional volumes warn
and leave the ordinary lighting available.

Three r186 maps TSL `dFdy` to `-dpdy`, so the face normal uses `dFdy` directly.
The analytic Rustwater Station fixture exercised three lobe directions,
trilinear interpolation and the volume's falloff on an NVIDIA adapter. Both
renderers read `[118,28,42]`, `[43,122,29]`, `[23,36,105]` and `[0,0,0]`.
The same points are black with `gi=off`.
[WebGPU texture format capabilities](https://www.w3.org/TR/webgpu/#texture-format-caps)
and [WGSL explicit-level sampling](https://www.w3.org/TR/WGSL/#texturesamplelevel).

The material's edge response follows the AO texture's green channel and its
grazing ramp. The volume and atlas both send their irradiance through the same
receiver hook. Rustwater Station's edge fixture read `[34,50,139]` from the
volume on both renderers. With a complete atlas at the same receiver, adding
the material's edge response increased its sRGB values by `[36,15,27]` on
both renderers.

Rust emits the brush field shared by diffuse bounce and cast shadows and the
opaque receiver wash in both languages. The adapter resolves the same stroke,
detail, filter and distant-hardware settings for GLSL and WGSL. It adds the
wash after probe reflection and uses the material's separate emission value.
The Rustwater Station effect images differed by 0.060 sRGB levels per channel
for strokes, 0.014 for pigment detail, 0.072 for the filter and 0.091 for the
filter with pigment. The filter comparisons disabled only the filter. The
hardware test also verifies that the authored variants stay on WebGPU in
automatic mode.

The pinned Stoa Medium, Low and Very Low deliveries carry v1 RGB8 probes.
Phase 3 retired that decoder in the current source, so v1 no longer triggers
a WebGPU feature fallback. A game adapter cutover needs a reviewed v2
delivery to retain probe lighting.

### Published lawn strokes

Both binders read the same companion and use the same named instance inputs
for position, receiving normal, pigment and stroke shape. The adapter keeps
the existing interleaved data, per-layer placement, alpha and distance
culling. A physical sun supplies a neutral stroke band, so the authored
stroke layers render independently of the light's style. The illustration
lighting pass supplies its evaluated band through the same receiving normal
to both ordinary grass and the stroke finish. Turf and transparent stamps
retain their distinct HDR coverage tags and alpha blend.

Rustwater Station's three layers drew 16,910 changed pixels on WebGL and
16,850 on hardware WebGPU. The actual GPU pipelines each used four vertex
buffers and seven locations. The four instance inputs shared the recorded
52-byte stream and kept their original widths and offsets. The device
admitted eight buffers and sixteen locations. The WebGPU hardware check
also opens the same fixture with automatic renderer selection.

Under the illustration sun, the turf read `[59,94,19]` on both renderers.
Changing its material's grass role produced RGB deltas `[-27,-1,-12]` on
both. The shaded stamps changed 17,652 WebGL and 16,907 WebGPU pixels. The
actual Stoa Medium and Low deliveries loaded 24 stroke meshes representing
71,317 placed strokes per tier on both backends. Very Low carries only the
ordinary grass materials. The broader Stoa scene still reports portable
WebGPU while other features remain gated.

### Published crowns

The leaf's glTF normal remains the crown's outward direction when the viewer
sees either side of the sheet. A normal map uses that same receiving normal
with either a supplied tangent or the derivative chart basis. The color pass
reads the painted stamp's fractional alpha for MSAA and uses the authored
cutout on a single-sample target. The shadow pass keeps that authored cutoff.

Rustwater Station matched on both renderers at `[39,103,43]` from the front
and `[45,105,47]` from behind. Both normal-map variants also matched on each
side. The native WebGPU pipelines record four vertex buffers with four
samples and alpha-to-coverage enabled, or one sample with coverage disabled.
The same sub-cutoff stamp region is visible with MSAA and cut out without it.
The active Stoa crown material uses the same four standard vertex inputs in
Medium, Low and Very Low. The full-input TreeSpec diagnostic and iPhone
throughput checks remain separate.
[WebGPU multisample state](https://www.w3.org/TR/webgpu/#multisample-state)

## Known gaps

- Both backends use the same `fitPublishedSun` for declared playable bounds. Unbounded rigs
  still set their shadow bias separately.
- **Fixed 2026-11-26:** static lighting now installs inside `declared.withVariants`, and
  `DeclaredLods.replaceMaterials` points the recorded material choices at the node materials.
  The gate treats a version 2 bake under another sun as unbaked, as WebGL does.

## Published HDR and occlusion passes

- **Bloom.** Both backends use a shared highlight threshold, luma and two mip
  weights. The adapter extracts a half-resolution RGBA16F light image, generates
  its mips and adds them before tone mapping. The post graph owns that target.
  This uses the scene's existing HDR pass. Three's general BloomNode would add
  a different blur and five mip passes. [WGSL explicit LOD](https://www.w3.org/TR/WGSL/#texturesamplelevel) ·
  [Three r186 RTTNode](https://github.com/mrdoob/three.js/blob/r186/src/nodes/utils/RTTNode.js)
- **Horizon occlusion.** Published perspective views read sample zero from
  the scene's depth attachment when it is multisampled. The edge light and
  horizon pass share reconstruction in view space. The horizon pass reads the
  original scene alpha for painted fringe coverage and multiplies the
  tone-mapped linear color before output encoding. The same effective intensity
  and shadow hue drive WebGL and WebGPU, including the baked-lighting default
  and the single-pass diagnostic override. The unported non-world AO paths
  still require fallback. [WGSL multisample reads](https://www.w3.org/TR/WGSL/#textureload)
- The hardware Rustwater Station edit that adds a bright emissive duct showed
  bloom on both backends. WebGL and WebGPU brightened 8,831 and 7,897 pixels by
  more than four RGB levels. The authored horizon fixture darkened 93,170 and
  93,412 pixels at the same threshold, with 89,630 shared. In the published
  industrial courtyard, the diagnostic horizon comparison darkened 26,379 and
  26,176 pixels with 20,926 shared.
- The industrial courtyard's bloom was stronger on WebGPU at the measured
  camera. Readback of the half-float highlight target agreed with independent
  extraction from each backend's source color. Mean highlight luma was
  0.036853 versus 0.036863 predicted on WebGL and 0.092959 versus 0.092991 on
  WebGPU. The difference is already in the source HDR values. It remains
  tracked in the lighting parity gate.
- **Shop surfaces.** Each authored look resolves through its own slot.
  Both backends share the existing published region bounds and camera gate.
  The stage samples color and depth only where a region covers the visible
  surface, and precedes the edge light and bloom. A shop look alone now
  requests the resolve on both backends, and an outside view can draw directly
  when it has no other post effects. The legacy delivery still supplies the
  two fixed shop regions. Those bounds can move to an authored delivery record
  when the exporter has a region field.
- All four shop looks produced distinct frames in Rustwater Station at the
  inside camera. With other passes disabled, the installed Stoa Very Low pack
  changed 50,593 WebGL and 34,099 WebGPU pixels above two channel levels
  between palette and off. The outside frames matched byte for byte within
  each backend. These Stoa WebGPU checks drew with the other missing features
  still reported for the portable view.

## Published renderer package

- The adapter owns published-scene preflight, lighting, material dressing and post
  passes. Studio owns the camera, controls, resize and redraw scheduling, and the
  visible renderer fallback. Both backends use the same published sun fitting and
  embedded glTF light selection.
- `@superspec/three/webgpu` is a separate entry so WebGL-only hosts can keep the
  existing import. Taking a host-owned Three renderer preserves device and canvas
  ownership for callers that replace maps. The adapter checks the initialized
  backend and listens for device loss and GPU validation errors. On map disposal
  it restores the host's light and scene settings and callbacks.
- The WebGPU map loader uses its own Three loading manager, so an abort closes
  its pending file requests and releases the renderer for a retry. The rig
  supplies its authored hemisphere color directly to the material patch.
  A separate hemisphere light in the host scene stays independently owned.
- Three r185 and r186 suppress the normal loss callback for explicit
  [GPUDevice.destroy()](https://www.w3.org/TR/webgpu/#dom-gpudevice-destroy). The
  adapter uses one observer per device for that event and removes each scene's
  listener on disposal. Three's [r186 RenderPipeline](https://github.com/mrdoob/three.js/blob/r186/src/renderers/common/RenderPipeline.js)
  and [PassNode](https://github.com/mrdoob/three.js/blob/r186/src/nodes/display/PassNode.js)
  own different resources. The adapter releases both, along with texture nodes
  it creates for display filters.
- A packed consumer using the game's Three r185.1 rendered two successive
  baked Rustwater Station opens on the same NVIDIA WebGPU renderer. Each drew
  50,458 triangles at a 480 × 360 drawing buffer with a 0.75 render scale.
  Disposing each map restored the host's actor, background and callbacks. The
  Studio hardware browser suite also passed with Three r186, including loss
  and validation-error recovery.
- The r185.1 painted cast smoke moved the shadow sampler declaration onto the
  same referenced texture node as the comparison input. Three r185 uses the
  first node for the shared binding, so a texture with no compare input there
  declares an ordinary sampler and fails WGSL validation. Standard and painted
  shadows now render in the packaged peer test. The custom sun-caster material
  override still uses the hook Three added in r186.
- The same r185.1 package test rendered with the bloom and horizon passes
  together. The shared depth sampler reads the scene pass's actual drawing
  size from the renderer. Three r185 supplies a mip parameter for a
  multisampled depth texture when queried through its texture-size node, which
  WGSL rejects.

## Published sky and environment

- The WebGL binder, WebGPU manifest preflight and Studio game host read the
  same modern document lighting record and fall back to the legacy scene
  record. The sky reader supplies both visible backends with linear radiance,
  sun direction, and the published fog. Each backend evaluates the baker's
  sine-elevation curve. Older maps with only game sky data use that curve too.
- A stated uniform or gradient sky now supplies the directional image for
  prefiltered reflections. The runtime builds the half-float equirectangular
  image from one computed row per latitude and delegates PMREM to the host's
  Three renderer. A rig keeps one prefiltered target, replacing it when an
  edit changes its effective radiance. Failed generation retains the previous
  target. The legacy studio room still supplies the fallback fill. Image skies
  still lack a runtime asset path. [Three PMREMGenerator](https://threejs.org/docs/#PMREMGenerator)
- On NVIDIA WebGL and WebGPU, the three independent sky checks produced
  identical RGB values above the horizon, below the horizon and under the
  legacy ground. The reflective duct gave `[231,101,63]` under a red stated
  sky and `[63,101,231]` under a blue one on both backends.

## Shop materials

- The built-in stock, hero props and steel finishes share their receiver and
  shop-region selection. The material stage receives the mapped diffuse
  color and roughness before the BRDF is set up, preserving the material's
  atlas and vertex tint. Display glass leaves the sun and environment in its
  lighting and skips direct spotlight contributions.
- For a worktop without an active local probe, the same proxy panorama and
  fitted jars supply the shallow reflection. The strip-only and raw choices
  remain available independently. An explicit local probe takes precedence
  in both backends. The host keeps the shop material response independent of
  the HDR shop surface look. [Three NodeMaterial](https://github.com/mrdoob/three.js/blob/r186/src/materials/nodes/NodeMaterial.js)
- At Rustwater Station on NVIDIA, WebGL and WebGPU stock, hero, steel and
  display glass reached 88,191/87,909, 91,634/91,428, 773/814 and
  28,235/27,911 pixels (maximum channel delta above three). The box-projected
  worktop reached 27,196/27,384. Stock outside the region and changing
  worktop fallback modes under an authored probe both stayed byte-identical.
  The installed Medium, Low and Very Low Stoa tiers all responded at the
  roast counter. At the Medium stock shelf, the change reached 197,654
  WebGL pixels and 192,695 WebGPU pixels above two channel levels. The
  stock angle returned identical frames in the Lower tiers with the shop
  finishes switched on and off.

## Published overlap outlines

- The WorldSpec outline reads the main scene depth at the end of the
  tone-mapped linear stage. Its near-side slope test, tangent-plane
  footprint fade and debug output share the WebGL constants. It reuses
  the four depth reads that recover the local normal. The authored
  contours stage still has its own surface and placement rules.
- Only maps with an excluded mesh create a separate depth pass. It uses
  the color pass's sample count and camera, restores the host's temporary
  render state, and allows the inexpensive depth material for ordinary
  opaque surfaces. Cutouts, displacement and special position or coverage
  keep the material's own raster path. Projected footprints share the
  depth bound in both renderers.
- Bright reflected light uses the current HDR alpha packing beside
  concrete coverage. The sun edge-light pass decodes its masonry mask
  separately. Grass and alpha-to-coverage retain their coverage.
  [Three PassNode](https://github.com/mrdoob/three.js/blob/r186/src/nodes/display/PassNode.js)
- At Rustwater Station on NVIDIA, the authored bench exclusion removed
  1,066 WebGL and 1,055 WebGPU ink pixels above ten channel levels. The
  compact pass exactly matched full materials. Turning up a uniform sky
  over the metallic bench and duct suppressed 3,644 and 3,572 ink pixels
  on WebGL and WebGPU respectively, leaving other surfaces outlined.

## Authored contours

- Contours read a shared single-sample geometry pass, independently of AO
  and overlap outlines. Its signed view normals blend geometric and compatible
  interpolated normals. An outline-exempt mesh still writes depth and an
  eligibility flag. A separate coverage pass draws only visible foliage in
  front of that depth. No geometry target or HDR resolve is needed unless a
  screen effect uses it. [Three PassNode](https://github.com/mrdoob/three.js/blob/r186/src/nodes/display/PassNode.js)
- Both backends share the authored line weights and thresholds. Pigment
  blends before tone mapping. One mipmapped ink image supplies crowd
  suppression and the line's near-surface color. [WGSL textureSampleLevel](https://www.w3.org/TR/WGSL/#texturesamplelevel)
- In the standalone Rustwater Station test, 25,767 line pixels agreed
  between WebGL and NVIDIA WebGPU, and neither drew ink on exempt meshes.
  The solid foreground leaf masked 1,282 and 1,280 line pixels respectively
  with no leaks. With contours and AO off, WebGPU allocated neither an ink
  texture nor an HDR scene target. The legacy published WorldSpec WebGL
  resolve uses its separate overlap outlines.

## Staged Klali gameplay

- The staged game branch `codex/klali-webgpu-staging` opens the published
  controller with the game's Three r185.1 renderer, scene and camera. It
  shares the game's prefetched GLB bytes, progress, retries and collision.
  The game owns input, network snapshots, animation, the HUD and the
  first-person weapon scene. The controller keeps static map lighting and
  live actor casters on the same sun. The staged backend is selected by
  `?map=stoacity&renderer=webgpu`. Other maps and default game entry still
  use the existing WebGL host. Device failure reloads into that host.
- Both backends read the same actor-bone, palette, finish and expression
  data. Generated bodies retain per-instance ink, layered outfit cutouts
  and first-person shadow casting. Authored People retain their own
  two-tone ramp, filtered scene shadow, skinned outlines, hair, cloth,
  expressions and first-person skin and sleeves. In a controlled fixture
  both renderers produced RGB `[255,166,15]` in light and `[5,25,229]`
  in shadow. The generated outfit's second texture layer yielded
  `[0,255,0]` and the cutout exactly matched the background.
  [Three r185 shadow mask model](https://github.com/mrdoob/three.js/blob/r185/src/nodes/functions/ShadowMaskModel.js)
- The RTX 5060 Ti ran real matches on the installed Medium, Low and Very
  Low Stoa tiers and the staged rebaked v2 equivalents. The authored
  People runs on the rebaked tiers used 46, 54 and 52 live shadow passes,
  respectively, while preserving input prediction, the viewmodel, one
  entry GLB request and a live shadow-size change. The local game sources
  are committed as `38bf4b6` and `16ce81f` in the staged worktree. The
  reviewed package tarball, companion maps, browser probes and screenshots
  are under `generated/klali-webgpu-package/`,
  `generated/stoa-webgpu-delivery/rebaked-v2/` and
  `generated/klali-webgpu/`. The game dependency pin and deployed maps
  await the consumer cutover.
