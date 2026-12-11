# Baked and real-time subsurface scattering

MaterialSpec should own two independently enabled effects. **Diffuse transmission**
lights the far side of a thin surface, such as a leaf or paper. **Surface diffusion**
spreads diffuse light between nearby surface points, softening a shadow edge on
materials such as wax. Start with TreeSpec leaves that use a baked material mask
and respond to the current sun. Prove the same material on an ItemSpec slot, then
add a fixed lighting bake for static receivers. Add real-time surface diffusion
when a close-up material needs it. [Crytek foliage shading](https://developer.nvidia.com/gpugems/gpugems3/part-iii-rendering/chapter-16-vegetation-procedural-animation-and-shading-crysis#162-vegetation-shading) · [Unity HDRP material modes](https://docs.unity.cn/Packages/com.unity.render-pipelines.high-definition@10.2/manual/Subsurface-Scattering.html)

## Existing paths

- Editable foliage has a lit sun wrap and backlight approximation, and a separate
  painterly canopy glow driven by openness and card shape. Published TreeSpec
  builds also bind ordinary materials to leaf geometry. The editable family and
  the ordinary material path both need explicit bindings and visual checks.
  [Editable WebGL foliage](../../browser/renderer/foliage-plants.ts#L623) · [Editable WebGPU leaves](../../adapters/three/src/webgpu/editablePlantLeaf.ts) · [TreeSpec scene assembly](../../crates/engine/src/treespec/scene.rs#L439)
- Published static lighting stores surface irradiance, sky visibility and sun
  visibility. The sun's direct light is evaluated at runtime. The current
  transport inputs carry triangle albedo and emission. Keep the new material
  inputs and any baked result explicit at the lighting boundary.
  [Published static lighting](../EXPORTS.md#published-static-lighting) · [Lightmap channels](../../crates/engine/src/lighting/lightmap.rs#L77) · [Staged lighting input](../../crates/types/src/bake.rs#L66)

## MaterialSpec contract

The first implementation uses the versioned MaterialSpec operation
`diffuseTransmission({ strength, red, green, blue, mask })` in `live`. Its tint
channels are linear. The existing live-argument bake packs the mask and the GLB
exporter writes the operation and texture reference to `extras.materialSpec.live`.
The Standard courtyard leaf recipe supplies the photographic street
tree's fixed sprigs through `appearance.leafTransmission`.

The shared GI bake evaluates this binding on the resolved UVs of ordinary
surfaces and on covered leaves before TreeSpec aggregates its crown. Lightmaps,
probes and reflection captures use the resulting reflected and transmitted
diffuse response. The renderer continues to evaluate direct transmission under
the active lights. The fixed direct-light bake and surface diffusion below
remain proposed work.

| Proposed field | Meaning |
| --- | --- |
| `subsurface.transmission.strength` | Fraction of the dielectric diffuse response available to transmit, from 0 to 1. Zero disables the lobe. |
| `subsurface.transmission.tint` | RGB multiplier for transmitted diffuse light, with each channel from 0 to 1. Use MaterialSpec's existing authored color convention and convert to linear RGB for shading. |
| `subsurface.transmission.mask` | Optional linear scalar from 0 to 1. A value of 1 uses the full authored strength, and 0 blocks transmission. An omitted mask is 1. |
| `subsurface.diffusion` | Later, an optional profile with RGB scattering radii in meters and a diffuse blend weight from 0 to 1. A zero weight leaves the local diffuse response intact. |

Store optional optical records in `superspec-types` and resolved resource bindings
in the shared model. Expose typed fields in the MaterialSpec SDK with finite
values and validated ranges. An absent record preserves existing shading.
MaterialSpec resolves mapping and companions with the same Rust rules in native
and Wasm. TreeSpec and ItemSpec bind the resolved material to a leaf or item
slot. TreeSpec supplies
card coordinates, side orientation, and canopy visibility inputs. WorldSpec
chooses material bindings and lighting policy through the existing authoring
paths. The Three.js adapter implements shading for editable packets and published
scenes. [MaterialSpec runtime and GLB contract](../material-language.md#runtime-bindings-and-glb-delivery)

Bake the scalar mask from a procedural field using the material's receiver
mapping, or admit an authored linear image through the usual companion path.
Use the existing material texture coordinates and sampler, including the
appropriate atlas transform. Keep cutout coverage independent and pad the mask
through atlas borders so transparent texels do not darken leaf edges during
mip filtering. Thicker leaf veins get lower mask values. If a solid prop later
needs a geometry thickness bake, generate metric depth from the local closed
mesh and convert it to a mask with the material's attenuation curve. Open cards
use the authored field. Select the mesh bake after measuring its benefit on a
solid prop.

The mask raster key includes the field or image content, parameters that change
the pixels, mapping or mesh inputs when used, resolution, filtering and bake
version. Tint, strength and a moving light can update a live binding without
rebaking a mask that samples none of them. Report missing or corrupt resources
with source-linked errors and keep the last valid preview available during
correction.

## Real-time transmission for leaves and items

Evaluate transmission as a local, directional diffuse lobe. The starting
response is `strength × mask × tint × max(0, -N·L) × visibility`, scaled by
the light's linear irradiance and the material's dielectric diffuse weight.
Orient the transport normal toward the visible side, using the card's authored
orientation after wind deformation where the billboard itself follows the camera.
Allocate the transmitted share from the diffuse reflection budget before
applying the tint. Keep glint and specular in their existing stages. A light
behind an opaque blocker must contribute zero transmission. Use the same
per-light visibility policy as direct lighting, with source-facing bias for
thin surfaces and any canopy self-occlusion applied once. A static sun mask is
eligible only when it represents the same incident-side query and the current
sun and receiver match. Otherwise, use live shadows for a shadowed light.

Implement sun first on WebGL and WebGPU, then exercise a live point or spot
light on the same material in ItemSpec. Add the lobe to diffuse lighting before
tone mapping. In the painterly path, feed the new contribution into the
lighting inputs that drive the foliage look and retire the overlapping glow on
opted-in leaves. Preserve the existing canopy treatment for legacy bindings.
If a published scene loads with a missing optical resource or an unsupported
optical record, keep the ordinary PBR material available and report the issue.

Retain textured transmission on near leaf cards. Use a coverage-weighted
average of the covered texels when a cheaper card LOD needs a constant. Far
canopy proxies can opt out or bind a separately tuned coarse response where a
test shows a visible LOD jump. Preserve existing coverage, wind, shadow proxy
and bark behavior. Use a shared material shader path with a constant-mask
variant for the low-cost profile. Check the geometry LOD and graphics preset
independently. [TreeSpec geometry and LODs](../../crates/engine/src/treespec/README.md#shrubs-and-trees) · [Graphics profiles](../graphics-settings.md#presets)

## Fixed lighting bake

Prove the first bake on a static, one-sided ItemSpec panel under a fixed
directional sun. Sample the resolved MaterialSpec at lighting texels and
evaluate both reflected and transmitted direct diffuse from that sun with
offline visibility. Publish their sum as optional linear RGB outgoing radiance on
the receiver's existing lighting UVs. Keep baked sky and bounce in the
existing irradiance channel and retain live specular. A valid result replaces
both live direct diffuse lobes for that sun on covered texels. Dynamic
fixtures and other lights continue through their own paths.

Record the receiver and covered lighting term, rig identity, bake version, and
resource reference. The bake key includes the applicable light settings,
receiver mapping and placement, occluders, material parameters and maps
sampled by the baker, and atlas settings. Use live transmission when the
resource is unavailable, the rig or placement changes, or moving shadow
casters must affect the receiver. Wind-driven foliage uses its shared mask and
live lobe. Crown occlusion and bounced light remain separate scene-lighting work.
[Baked lighting ownership](baked-lighting.md#the-transport-contract) · [TreeSpec global illumination](treespec-gi.md)

For the first static surface-diffusion study, filter the reflected diffuse
response in the receiver's UV chart with a normalized RGB kernel at the
authored metric radii, then add transmission. Compare against an offline
scattering reference on a wax fixture. Require chart padding and seam handling
before using the method on multi-chart receivers.
Publish the filtered result under the same ownership rule for the covered light.
[Texture-space diffusion reference](https://developer.nvidia.com/gpugems/gpugems3/part-iii-rendering/chapter-14-advanced-techniques-realistic-real-time-skin)

## Real-time surface diffusion

For close-up wax or skin, test a separable screen-space filter on the diffuse
buffer for opted-in opaque receivers. Convert the material profile's metric
radii to pixel radii at the receiver's depth. Weight samples by depth and normal
agreement and reject samples across unrelated material or object boundaries.
Blend the filtered result with local diffuse before recombining it with sharp
specular and emission in linear HDR. Keep thin-surface transmission separate
from the filter and skip any diffuse term that has already been filtered in the
fixed bake. Gate the pass on visible eligible materials and benchmark it before
enabling it on a graphics preset. Lower tiers can keep local diffuse with live
transmission. [Separable Subsurface Scattering](https://www.iryoku.com/separable-sss/)

## Delivery and acceptance

Put the versioned optical record and texture references in
`extras.materialSpec` using the existing GLB material delivery boundary.
Carry the mask through dependency collection, LOD material selection, texture
residency and texture remapping in every delivery tier that uses it. Use the
published lighting resource mechanism for scene-specific baked data. Standard
glTF importers get the ordinary PBR material and cutout fallback. Report the
omitted effects in the export report. Evaluate
`KHR_materials_diffuse_transmission` as an interoperability mapping once the
specification and target loaders support the required subset. [Khronos diffuse transmission proposal](https://github.com/KhronosGroup/glTF/blob/main/extensions/2.0/Khronos/KHR_materials_diffuse_transmission/README.md)

| Milestone | Required proof |
| --- | --- |
| Shared transmission and mask | Save and reopen one MaterialSpec recipe. Use the same source and companions on a TreeSpec leaf and a thin ItemSpec receiver, including authored AML and ordinary export. Compare native and Wasm output and exercise a missing companion, recovery, and legacy output. |
| Live shading and tree LOD | Sweep the sun from front to back, then repeat with a blocker, a dark vein, zero strength and a colored light. Check both sides, wind, cutout silhouettes, bark, and near-to-far transitions in editable and published views on both backends. Prove that light and tint edits reuse the mask. |
| Fixed bake | Compare the same panel with the fixed result enabled and with live lighting under the baked rig. Verify no doubled light or specular change, then move the sun and confirm the live fallback. Repeat the bake to check determinism and change each relevant input to verify invalidation. |
| Surface diffusion | Use a close wax fixture, a sharp highlight, a shadow edge and an unrelated adjacent object. Compare fixed and live diffusion to the reference, check scale across camera distances, and measure GPU time and memory with and without the pass. |

Use the [Render Test Scene](../../tests/studio/test-scene/quick.aml) and shared
fixtures for focused checks. Run `npm run test:render:smoke` first for renderer
changes, then `npm run test:smoke -- <feature>` for each affected feature and
`npm run test:full -- <feature>` when that feature is ready. Run
`npm run check:architecture` for Rust ownership changes. Measure cold and warm
bake work, mask bytes and residency, and frame cost on representative hardware
before selecting defaults.
Stage the affected authored map in LevelSpec and verify the corresponding game
delivery on each affected graphics tier, including companion requests and
physical-output parity for this visual feature. Update consumer pins after review.
[Testing workflow](../TESTING.md#scales) · [Material integration and map delivery](../WORLDSPEC-WORKFLOW.md#materialspec-integration-acceptance)
