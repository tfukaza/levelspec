# Updating a WorldSpec map

Use this workflow when a MaterialSpec finish, StudioSpec prefab, or TreeSpec plant
changes a map. The handoff runs from the source definition through the theme and
authored AML to the staged game pack. Check the change where the player will see it.

## MaterialSpec integration acceptance

Each new or changed material must be usable through the shared MaterialSpec
definition and its companions. Keep parameters, dependency identities, physical
mapping, and LODs with that source. Let items, trees and themes choose bindings
and parameter values through their normal interfaces.

| Consumer | Verify through its normal entry point |
| --- | --- |
| MaterialSpec | Open the recipe, edit a public parameter, then save and reopen with its dependencies and settings intact. |
| StudioSpec mesh geometry | Bind the recipe or layer to a compatible item slot. Check the real receiver's UV scale and orientation. Save and reopen the assignment. |
| TreeSpec | Resolve the same material through a compatible part or foliage slot. Verify a visible placement and any declared LOD transition. |
| LevelSpec and WorldSpec | Build authored AML with the selected theme. Verify the semantic binding on the delivered item, tree, or architectural receiver. |
| Exporter and runtime | Export with the usual target options and open the result in the supported viewer or game. Check maps, companion paths, transparency, normals, LODs and live effects that the recipe uses. Document and verify the baked appearance for targets that lack a live operation. |

Use a representative compatible receiver in each pipeline. For receiver-specific
materials such as decals or foliage, verify the appropriate role and keep the
role's required inputs explicit. Check native and Wasm with the same saved inputs
when both expose the entry point. If a supported path loses a binding, dependency
or effect, fix it at the shared boundary before marking the material complete.
For existing map placements, run the delivery checks below for every affected
graphics tier.

Author the UV0 charts of imported props in their modeling source before catalog
registration, including surfaces that might receive a finish later. Keep existing
authored islands and material slots when repairing a source asset. Check
procedural props both at generation and after the MaterialSpec bake, with
representative straight and curved shapes at more than one size. Apply an
unlit checker temporarily to the delivered UV0 using its material texture's
texel aspect ratio. Inspect lighting UV1 against the lightmap separately.

Use the same meter-sized checker in the material recipe on all comparison
receivers. The atlas checker measures output texels. A 0.25 m recipe checker
measures the physical pattern and should keep its 0.25 m × 0.25 m cell size
when geometry dimensions or the bake budget change. Physical meters
projection supports planar charts on arbitrary geometry. A meter-authored
wrap chart keeps continuous pattern phase on a cylindrical surface.

## Find the source and the placement

| Change | Source to edit | How the map picks it up |
| --- | --- | --- |
| MaterialSpec color, gloss, normals, or weathering | The material program, its inputs, or the theme's binding and parameters. Edit a shared program for a shared change. Edit the theme binding for a theme-specific finish. | Follow the material slot or receiver role from the item or AML through the theme. Check the actual receiver's scale, orientation, and seed. |
| Prefab shape, props, or finish slots | The owning prefab, its mesh geometry and local assets. | The map supplies the item and its exposed parameters. Use a procedural construction plugin for editable buildings. Check attachments, material slots, and declared LODs for the affected variants. |
| TreeSpec canopy, bark or planting shape | The [TreeSpec definition](../crates/engine/src/treespec/README.md#standard-foliage), its appearance and its declared LODs. | Standard AML uses `<foliage>` with a theme role or catalog source. Check the trunk and canopy at near and far distances. |

Keep generic spec code and reusable assets in their SuperSpec owners. Keep
theme bindings with their authoring recipes. Keep map placements, authored companions, and
integrated map checks in LevelSpec. Resolve a broken binding at its source
before rebuilding. [Authoring guide](AUTHORING.md) · [LOD contract](LOD.md)

## Rebuild and verify the affected map

For a change to distance levels or assembly coverage, compare the source and candidate through the same delivery and camera path. Record where the geometry and finish switch, how the submitted work changes, and any visual compromise accepted at that distance. [LOD golf](LOD.md#lod-golf)

1. **Record the inputs.** Identify the map, AML revision, companion assets,
   affected placements, and graphics tiers. When another agent is editing the
   map, agree on the revision and preview destination. Use a separate
   `generated/` directory for the candidate.
2. **Check the source in context.** Use the compact Render Test Scene for focused
   material and item checks, or the existing TreeSpec fixture for tree changes.
   Open the actual map AML with its companions in WorldSpec. Confirm the
   intended material reaches the receiver, the prop or tree is visible at its
   placement, and the detail survives the intended LODs. Run the relevant
   native and Wasm checks for compiler changes. Run `npm run check:architecture`
   for Rust ownership or dependency changes.
3. **Regenerate the delivery.** Use the map's documented publisher. Rebuild
   any native helpers and browser or headless bundles that embed changed code
   or assets. Compile from the selected AML revision, then run the relevant
   bakes and packaging. Reuse verified caches and keep the map's approved
   density, seeds, and delivery settings. A preview render alone does not
   refresh a baked asset.
4. **Check the runtime handoff.** Stage the entry GLB with all manifest
   companions. Publish the entry after its companions are present. Use matching
   collision and navigation records when the layout or physical geometry
   changes. For a visual-only edit, compare those records or reuse them after
   confirming that the physical inputs match. Keep the source distribution pin
   unchanged until the implementation has been reviewed.
5. **Review in the consumer.** Open the staged map in the game and verify the
   entry requested for each affected profile in the Network panel. Check for
   missing companion requests. Compare the same camera, profile, and lighting
   before and after. Capture a close view for finishes and attachments and a
   street or traversal view for placement and LOD. Measure the entry plus the
   companions in each delivery manifest. Report mobile sizes and any intentional
   fallback. [LevelSpec source pin workflow](../../levelspec/docs/SUPERSPEC.md)

## Stoa and Klali

The Modern Industrial Stoa project lives under `projects/klali-stoa-modern-industrial/`
in LevelSpec. Stage its World Studio project and build the survey's gameplay
layout. Run `tools/lighting/publish.mjs` against those inputs, then install
Standard, Low and Very Low with `tools/delivery/install-klali-stoa.mjs`.
Open Stoa in a local Klali session and verify each tier and its matching
collision and navigation. [Stoa source and delivery guide](../../levelspec/projects/klali-stoa-modern-industrial/README.md)
