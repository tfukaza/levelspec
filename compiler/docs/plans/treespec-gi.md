# TreeSpec global illumination

The Industrial Courtyard should show both sides of foliage light transport.
Its trees should receive the shadowed sky and color bounce of the surrounding
concrete. Where direct sun reaches the crowns, green light reflected by their
leaves should reach nearby surfaces and other foliage. The same TreeSpec
definition should work under any compatible LightingSpec profile or in another
world. The world bake stores scene lighting separately from tree pigment and
meshes.

The [paged bake](lightmap-optimization.md#acceptance-and-treespec-handoff) uses
shared directional probes for foliage receivers and a cached TreeSpec canopy
proxy in the transport scene used by every surface page and probe. The compact
Tree Lighting Test verified green bounce onto neutral surfaces and zero RGB
irradiance in a dark rig. Enabling the canopy contribution preserved canonical
collision bytes.

## Before local probes and canopy transport

The published lightmap already bakes local sky and bounced light for charted
surfaces. The version 2 probe volume stores six directional RGB lobes of
**bounced** irradiance. Uncharted WorldSpec meshes still use the live global
ambient and environment alongside that bounce, so foliage under a slab can
receive too much sky light. The foliage palette now stays within the luminance
of its PBR diffuse input. That input can still be too bright under cover.

The compiled-scene transport extractor reads visible static meshes, excludes
blended materials, and uses mean material and vertex pigment for opaque or
masked triangles. Its inputs omit WorldSpec's foliage instance batches and
masked leaf coverage. Feeding the visual card triangles directly into
that extractor would treat transparent parts as solid. Feeding a shadow proxy or
every render LOD into transport would exaggerate both occlusion and color bleed.

## 1. Receive local indirect light

- Extend the shared [baked lighting volume](baked-lighting.md#volumes-the-extensible-primitive)
  with a versioned record for directional sky irradiance, bounce irradiance and
  sky visibility. The baker can accumulate these terms during the same gathers.
  Keep the terms separate for diagnosis and specular occlusion. Measure whether
  the added fields belong in a companion or can share a compact encoding before
  choosing the shipped layout.
- Sample the volume in world space using each receiver's position and shading
  direction. Use the stable crown, bark or growth normals supplied by TreeSpec
  for foliage. In WebGL and WebGPU, feed local sky and bounce into the material's
  diffuse lighting stage before the foliage palette and disable the global
  diffuse ambient contribution for those samples. Use sky visibility to limit
  environment specular, with local reflection captures where available. Preserve
  emission and live direct sun and fixture visibility. Charted receivers keep
  their lightmap. Apply leaf micro-occlusion only to indirect light and account
  for the crown-scale occlusion in the bake once. Older probe records keep their
  additive behavior.
- Start with the scene's normal probe spacing. Use validity and visibility when
  blending neighbors near slabs and walls, and measure leakage in the compact
  fixture. Add a local finer region only if the standard grid loses the split
  between the shaded and open sides of the same canopy.

## 2. Contribute reflected light and canopy occlusion

- Compile one deterministic transport representation from the same TreeSpec
  generation and bound MaterialSpec as the visible asset. Include solid bark and
  a sparse crown field with directional projected leaf coverage and linear leaf
  reflectance. Start by depositing generated leaf sites or fitted marks into a
  coarse tree-local grid. Use the actual retained alpha coverage and pigment of
  the resolved leaf material. Grass can use the same interface via its blade
  and tuft data after the tree path is verified.
- Place the field in the world with the TreeSpec instance transform. A ray can
  travel through gaps or interact with the foliage. At an interaction, split
  energy between reflected, transmitted and absorbed light with bounded optical
  coefficients. The resolved MaterialSpec operation supplies the transmission
  strength, linear tint and mask. Thin materials on ordinary meshes use the
  same reflected and transmitted terms. The baker gathers light from the sky,
  sun and fixtures, then carries both terms into lightmaps and probes.
  Let the same representation attenuate the sky and sun paths used by the bake.
  A green leaf in darkness contributes zero light. View-dependent fading,
  shadow-only meshes, soft interior color marks, and screen-space effects stay
  in rendering. Live shadow behavior remains a material choice.
- Cache the tree-local representation by generated source and dependencies,
  resolved optical inputs, seed, and transport resolution. Cache scene transport
  by proxy content and placement together with the receiving geometry, rig and
  bake settings. Two instances can share their tree-local representation while
  receiving different world lighting. A move or leaf pigment change invalidates
  the affected scene bake. Switching a renderer LOD or changing a post-lighting
  filter leaves the transport identity intact.

## 3. Integrate and verify

The volume and runtime work can proceed in parallel with the TreeSpec transport
representation after agreeing on the portable inputs and energy conventions.
The baker integration joins them. TreeSpec owns plant geometry and optical
inputs, MaterialSpec owns reflectance, the shared lighting baker owns world
transport, and LightingSpec selects the rig and optional lighting effects. The
Three.js adapters consume the same published records in both backends. Keep the
portable records in the shared types and model crates and world-space baking in
the engine's offline authoring path. Native and Wasm resolve the same TreeSpec
inputs and dependencies.

Use the compact Render Test Scene for iteration. Test identical trees in the
open, beneath a roof, beside a colored wall, and in darkness. In linear readback,
the lit canopy should reflect green onto a neutral receiver, the same canopy
under cover should receive less sky than the exposed crown, and removing the
foliage should remove its bounce and attenuation. A neutral leaf material with
matched luminance should remove the green cast. Check no light in darkness,
no leak through a solid slab, no change to the direct term when the GI layer is
toggled, and no transport changes across visual LODs. Check masked coverage,
both backends and the older volume format. Report bake time, decoded volume size
and per-frame sampling cost before selecting the delivery budgets.

Use the Industrial Courtyard for end-to-end day and night review in both themes.
Inspect the taller crown where the sun crosses it, shaded leaves below, and the
neutral concrete nearest the garden. Compare a foliage-contribution toggle in
the bake while holding the world layout and profile constant. Keep the transport
and its verification shared between the two themes.

The compact authored fixture `tests/studio/test-scene/lighting-trees.aml` kept
the same collision and probe positions with tree transport enabled and disabled.
With tree transport enabled, 1,902 lightmap texels gained more than 0.001 linear
green relative to their red and blue channels. The dark run recorded zero
irradiance in every lightmap texel and in every directional probe lobe.
