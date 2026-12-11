# TreeSpec procedural trees, bark, and wind

Build a whole tree from one seeded definition. Authors should be able to shape
the trunk, set where limbs grow, open gaps in the crown, and adjust leaf density
without editing a mesh. Start with the photographic Industrial Standard street
tree. Keep its existing MaterialSpec leaf transmission, and give the trunk and
branches their own reusable MaterialSpec bark. The same tree should sway in
Studio and in the delivered scene.

TreeSpec already grows seeded branch centerlines, tapers bark tubes, distributes
leaves, and generates LODs. The version 1 Standard street tree shipped fixed
sprigs and a flat bark color. The older editable canopy sways about the plant
base and flutters its leaves. Fixed sprig delivery drops the animation data.
Its separate shadow-only crown is a cheap caster, and the visible backing mesh
already has casting disabled. [TreeSpec output](../../crates/engine/src/treespec/README.md#shrubs-and-trees) · [Existing wind](../../browser/renderer/foliage-plants.ts#L424) · [Fixed tree assembly](../../crates/engine/src/treespec/scene.rs)

The photographic Standard courtyard uses the version 2 street-tree source
through its existing `courtyard-tree` role. The Test Scene uses the role and
the catalog key through ordinary AML placement and export. Studio controls,
fork blending, and hierarchical wind are still ahead.
[Version 2 authoring](../../crates/engine/src/treespec/README.md#version-2-growth) · [Test Scene comparison](../../tests/studio/test-scene/tree-growth.aml)

## 1. Procedural growth and foliage

Add a version 2 `.tree.json` definition. Keep version 1 readable with its
existing growth and appearance. Use bounded, named branch rules that refine the
current recursive generator. One broadleaf definition should cover several
silhouettes by changing a few parameters. Prove this with a narrow street tree
and a wider, more open crown before adding more growth rules or presets.

| Author control | Generator behavior |
| --- | --- |
| Stem count, height, base radius, clear-stem height, heading, lean, taper, and base flare | Grows one or more stable stems from the planting plane. Radius and heading profiles along each stem control its silhouette and bends. |
| Branch rules keyed by name, depth, or parent rule | Each rule defines its attachment range, candidate count or spacing, azimuth pattern, and spread. Length, angle, taper, and upward or downward curvature can vary along the parent. Support single, alternating, and whorled placement through the same rule evaluator. |
| Crown profile and local pruning | A height-to-width profile guides limb reach. A crown boundary and bounded tree-local exclusion volumes trim growth and create clear gaps. Show these guides in Studio so authors can see which control is shaping the crown. |
| Leaf-bearing rules, start and end along the shoot, spacing, size, aspect, tilt, and variation | Generates leaf or sprig sites on selected branches and tips. Each site records its branch, attachment position, orientation, and stable thinning rank. Density and tuft or fan layout control coverage separately from the wood. |
| LODs and budgets | Derive every level from the same rest skeleton and leaf sites. Reduce ring counts, twig depth, and leaf coverage using stable ranks. Fit coarse foliage from retained coverage and review the silhouette in the actual distance transitions. |

Use a shared tree-local rest skeleton with parent IDs, attachment distance,
centerlines, radii, and continuous frames. Derive random streams from the seed,
parent path, rule name, and candidate index so a pruned sibling or a material
edit cannot shift the randomness on untouched limbs. Preserve attachment
stations when simplifying parent meshes. Improve the visible trunk and primary
fork transitions using local fillets or blended junctions first. Keep a simple
tube path for small wood and distant levels. Reuse the existing budgets,
cancellation, and source diagnostics. Any additional controls must have finite,
bounded validation and report the source field on failure. Reject cycles in
branch rules before generation.

Keep separate records for rest growth, leaf sites, render LODs, and wind response.
The same leaf sites can emit close cutout geometry and coarser sprig cards.
Reassign fine leaf motion to retained ancestors when twigs disappear, and keep
the same rest pose and overall crown size. Use the existing photographic sprig
layout where compatible with the current transmission mask. If a new leaf
layout is used, deliver color, coverage, normals, and the transmission mask
against the same UVs.

Use the existing TreeSpec source and preview entry points. Add a grouped source
editor for stem and crown, branch rules, foliage, materials, and wind. Provide a
seed control, a branch skeleton and leaf-site overlay, LOD selection, and wind
pause and scrub. Persist edits into the reusable definition. Invalid edits keep
the last good preview. AML continues to choose the asset, theme role, and
placement transform. Canonical collisions and navigation stay with their
existing physical owners. [AML foliage placements](../AML.md#themes-finishes-and-lighting)

## 2. Standard street bark

Ship a reusable MaterialSpec street-bark recipe in the Standard catalog and bind
it to the version 2 photographic courtyard tree. Use layered gray-brown pigment
with subtle warm and cool variation, long irregular furrows, and a finer grain
that breaks up close highlights. Give the furrows shallow tangent-space relief
and vary roughness between ridges and grooves. Keep weathering restrained. The
same bark should read on a trunk and on lighter, smoother young branches.
Direct light, crown shade, and bounce come from scene lighting.

Bind the recipe through a general TreeSpec material slot using shared MaterialSpec
resolution and parameter overrides. Resolve catalog and project-local sources,
imports, and image companions through the normal dependency path. Use the same
binding seam for leaves and backing when their mapping is supported. Preserve
inline materials and the existing version 1 `leafTransmission` binding. The
new leaf slot should carry `diffuseTransmission` from its MaterialSpec source
through ordinary delivery. Preserve TreeSpec's generated alpha and normal maps
when the assigned recipe supplies only transmission.

Use rest-space branch UVs with V measured along the centerline and U around the
surface. Keep grain aligned on curved limbs, maintain phase between LODs, and
give the wrap seam matching pigment and normals. For a repeating tile, choose a
whole number of repeats around a reference girth and hold that mapping down the
branch. Fade fine relief on thin twigs where that would distort the scale. Give
visible cut ends a separate cap mapping and end-grain finish. Bake portable
base color, normal, and roughness with normal mip filtering. Let reduced tiers
use smaller maps or less fine relief while keeping the broad pigment pattern.
Test the same bark source on a compatible ItemSpec cylinder as well as on the
fork and limbs of the street tree. [MaterialSpec mapping](../material-typescript.md#what-exists) · [Material integration acceptance](../WORLDSPEC-WORKFLOW.md#materialspec-integration-acceptance)

## 3. Hierarchical wind

Derive a bounded rig from the rest skeleton. Retain joints for the upper stem
and primary branches, add lighter tip motion near the camera, and bind leaf
sites to the branch frames that support them. Each child inherits its parent's
deformed attachment frame before applying its own bend. Blend woody geometry
across the parent and child at forks. Flutter leaves around their own anchors
after branch motion. The stem base stays planted. Rotate leaf normals used by
diffuse transmission, and move the bark tangent frame with the wood so the
normal map follows the surface.

TreeSpec owns stiffness by branch order or diameter, maximum sway, and leaf
flutter. The runtime host supplies a world-space wind direction, strength,
gust input, and time. Use one coherent gust field across placements with seeded
differences in response. Keep trunk sway slow and branch flex and flutter
progressively faster. Start with a deterministic, bounded response evaluated
from time and wind, with explicit calm and freeze modes for screenshots and
tests. Evaluate one joint palette per active placement for all of its draws.
Start with two joint weights on woody vertices and one attached frame per
leaf site. Measure CPU update and palette upload before choosing a more
expensive representation.

Carry optional, versioned rig, weights, and conservative deformation bounds in
the shared model. Export ordinary glTF geometry and PBR materials in the rest
pose, plus optional wind data understood by the shared Three.js adapters. Use
the same pose inputs in editable and published WebGL and WebGPU. Verify
instanced and plain-node delivery, coordinate conversion, and the rotated and
nonuniformly scaled placements in the courtyard. Check vertex attribute limits
on both backends before selecting the packed weight and joint encoding. Expand
culling bounds for maximum configured deflection. Keep a common clock and
parent pose across LODs so changing level retains phase. Reduce secondary
branch motion and flutter with distance or profile. Distant trees can settle
to the rest pose, with a short transition where the difference is visible.
[Published vertex attributes](vertex-attributes.md)

Use an articulated, perforated canopy shadow representation for nearby trees.
Start with a small alpha-cutout sprig set selected from the same leaf sites,
and move it with the same rig as the visible canopy. Bark uses the same pose
in its color and depth passes. Measure this against the solid proxy and full
cutout casting for both cost and the amount of light passing through. Retain a
cheap static shadow mode for distant or reduced deliveries. Keep the visible
backing crown out of the depth pass. Shadow updates follow the chosen caster
policy, with a bounded motion or time threshold for dynamic updates if needed.
Coordinate with the lighting work so each receiver uses one direct visibility
term for the moving canopy. The world bake uses rest-pose coverage and material
inputs for static indirect transport. Wind time and render LOD do not change
that transport identity. [TreeSpec GI](treespec-gi.md) · [Leaf transmission and visibility](subsurface-scattering.md#real-time-transmission-for-leaves-and-items)

## 4. Integration and acceptance

Start with source validation, branch and leaf controls, and a static version 2
tree in the [Render Test Scene](../../tests/studio/test-scene/quick.aml). Prototype
the bark recipe on a curved receiver and test the wind rig at fixed times
under a controlled light while the lighting changes are in progress. Wait to
finalize moving shadow behavior until the shared lighting path can be checked
with animated geometry in the delivered scene. The Gaussian Birch and Kowloon
street assets can adopt parts of the new system through their own appearance
and delivery checks.

| Check | Evidence before the courtyard switch |
| --- | --- |
| Growth | Native and Wasm generate matching version 2 skeletons, leaf sites, and render packets for fixed seeds. Prove that rule edits change the intended branch region, unaffected sibling IDs survive pruning, and density edits reuse the wood. Check version 1 fixtures, invalid ranges, empty foliage, budgets, and cancellation. |
| Bark and leaves | Save and reopen the recipe and definition through ordinary authoring paths. Use identical views of a trunk, curved limb, and fork under neutral and grazing lights. Check grain, wrap and cap seams, material LODs, mobile maps, and retained leaf transmission under backlight. |
| Motion | Check the same fixed poses in editable and delivered WebGL and WebGPU. Compare calm, gust, and scrubbed frames. Assert planted roots and matching branch and leaf anchors, including at max wind and during a LOD switch. Compare crown silhouettes and shadows at the same time, including where moving shade crosses transmitted leaves. |
| World delivery | Open the authored Industrial Courtyard, then publish and inspect the game record at every affected preset. Use matching overview, close-up, and traversal views. Verify companions, geometry and graphics LODs, and unchanged canonical collision and route witnesses. |
| Cost | Record baseline and proposed cold and warm generation, bake and decoded texture size, geometry and rig bytes, update and upload cost, and completed color and shadow frame times. Use the single-tree fixture and a repeat planting on hardware. Include windy, calm, and reduced runs. Use the comparison to choose rig, texture, and caster budgets before switching the theme. |

Keep growth, material raster, motion, placement, and world transport keys tied to
their actual inputs. A bark pigment change can invalidate the material and
dependent lighting without regrowing the tree. A wind response edit can update
its binding and bounds without rebaking the bark. A placement edit reuses the
local tree data and updates placement-dependent lighting where needed. Preserve
content sharing across repeated trees.

Start render changes with `npm run test:render:smoke`, then run focused TreeSpec,
MaterialSpec, runtime, or export suites as applicable. Run the architecture check
for shared ownership changes. Register added tests in `tests/suites.mjs` and use
the [map delivery workflow](../WORLDSPEC-WORKFLOW.md) for the switch. After each
completed implementation phase, review the touched area for drift using the
repository's `untangle-codebase` workflow before starting the next phase.
