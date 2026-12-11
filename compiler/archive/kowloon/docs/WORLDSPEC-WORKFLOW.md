# Updating a WorldSpec map

Use this workflow when a MaterialSpec finish, ItemSpec prop, or TreeSpec plant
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
| ItemSpec | Bind the recipe or layer to a compatible item slot. Check the real receiver's UV scale and orientation. Save and reopen the assignment. |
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
| ItemSpec shape, props, or finish slots | The owning item definition and its local assets. Extend the shipped `@kowloon/building/building.item.json` for Kowloon façades. | The map supplies the item and its exposed parameters. For Kowloon buildings, use `<city><building>` in AML. Check attachments, material slots, and declared LODs for the affected variants. |
| TreeSpec canopy, bark or planting shape | The [TreeSpec definition](../crates/engine/src/treespec/README.md#standard-foliage), its appearance and its declared LODs. | Standard AML uses `<foliage>` with a theme role or catalog source. Kowloon AML uses `<city><tree>` and the Stoa packer prepares its foliage. Check the trunk and canopy at near and far distances. |

Keep generic spec code and reusable assets in their SuperSpec owners. Keep
Kowloon recipes, bindings, and theme assembly under
`worldspec::themes::kowloon`. Keep map placements, authored companions, and
integrated map checks in LevelSpec. Resolve a broken binding at its source
before rebuilding. [Authoring guide](AUTHORING.md) · [Kowloon AML](AML.md#city-layouts) · [LOD contract](LOD.md)

## Rebuild and verify the affected map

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

Stoa is authored in LevelSpec at `projects/klali-stoa/scene.aml`. The project
README has toolchain setup and navigation commands. The SuperSpec
`tools/kowloon-export/` publisher compiles the arena and the distinct city
prototypes, bakes building materials, assembles the map, then prepares
the delivery for each tier. [Stoa rebuild instructions](../../levelspec/projects/klali-stoa/README.md#rebuild)

| Klali graphics preset | Building `--graphics-detail` | Bake density setting | Delivered entry |
| --- | --- | --- | --- |
| High and Very High | `0` | `--density medium` or the project's approved base density | `stoacity.glb` |
| Medium | `1` | `--density low` or the project's approved reduced density | `stoacity.low.glb` |
| Low | `2` | `--density very-low` or the project's approved minimal density | `stoacity.very-low.glb` |

Building detail selects the authored geometry and finish layers. Bake density
controls atlas texels. Delivery controls the packaged geometry and textures.
These are separate settings. Check explicit `graphics-detail` values in the AML
because a building can override the compile default.

For an Ultra still of a procedural building, compile with `--graphics-detail 3`
or add `graphics-detail="3"` to the lots in a review copy of the AML. Bake the
building atlases with `--density ultra` at the full authored texel density, and
pass `--ultra` to `pack.mjs` for the authored Ultra surfaces and denser probe grid.
Pass `--lighting=@stoa/arcade` when the review uses Stoa’s overhead sun and
continuous bounce. The named lighting record selects the scene style at any
graphics tier. Stoa's fixture accents use the `@stoa/arcade` fixture layout.
Pass `--fixtures=@library/key` to select a different authored fixture layout.
Build and stage this capture separately from the real-time map packs.

For an authored AML scene, `superspec bake --ultra` selects the uncapped
material profile and a denser lighting bake. The defaults request a 2048
texel lightmap page, probes every 0.75 meters and 256 pixel reflection
captures, with at least five diffuse bounces. WorldSpec fits its default
material density to each receiver's atlas allowance. MaterialSpec keeps
explicit densities exact. Capture a named Z-up camera
through the native viewer at the output resolution, with 2× supersampling
per axis by default.

```sh
superspec bake scene.aml --ultra --out generated/still --cache generated/lighting-cache
node tools/capture-still.mjs generated/still/scene.glb views.json courtyard-overview generated/still/overview.png
```

Use `superspec bake --game` for a real-time delivery with its separate
collision GLB, game record and validated scene manifest.

Ultra arcade walls and soffits carry a crease-distance ramp and polish strength
in the existing material-property atlas. The Three.js runtime sizes the
highlight in viewport pixels while retaining the local physical width limit.
Non-Ultra concrete packs bake the polish at 40% of the authored edge width.
Bevel normals and chipped relief still use their full authored profile.

Ultra arcade normals use the same metric chart resolution as color. The
building baker retains at least 128 texels per meter across a rounded
concrete balcony and its straight returns where the source bake supports it.
Measure density from the delivered UVs and the texture dimensions when
verifying a receiver.

Set the shared façade and structural finish targets in the Kowloon street
material catalog's [`texelDensities`](../crates/engine/src/worldspec/themes/kowloon/assets/materials/city/street-materials.json).
A target is in texels per world meter of placed geometry, including scale.
An anchored or UV-projected finish can still follow the item while using
world-meter chart sizing. Set an ItemSpec slot density only when its artwork
needs a distinct rate, such as lettering.

Atlas and tier budgets can reduce the delivered rate. The Ultra building
exporter keeps the source rate for these shared façade materials. Long
receivers can still reach the compiler's receiver-size cap. The Ultra arena
baker reserves part of its budget for thin lightwell fascias and taller
retaining walls and keeps their color and normals at the same chart resolution.
Review the actual delivered rate when a material reads differently across
two surfaces.

Run the stages in this order for each affected tier:

1. Run `python compile.py <superspec-cli> <tier-build-dir> --graphics-detail <level>`
   from the Stoa project. This produces the arena, local prototypes,
   `placements.json`, and `stoacity-masonry.json`.
   Set `RUST_CLI` to the same SuperSpec executable for lighting, geometry
   publication, and mobile repacking in the later stages.
2. Run `node bake-buildings.mjs <tier-build-dir> --density <preset>` there.
   The native MaterialSpec baker publishes the receiver maps on the original geometry.
   Supply a prototype such as `building-6` before the flags for a focused bake.
   Rebuild the headless bundle with `npm run build:headless` in SuperSpec when
   changing embedded recipes, item definitions, or the city shading project.
   For building kit changes, `node --test tests/headless-building-levels.test.mjs`
   checks that the resulting headless and native builds agree across tiers.
   When reusing an unchanged building bake, keep its `-pbr.glb` and receipt
   together so the baker can verify them against the current inputs.
3. Run `node --experimental-transform-types --max-old-space-size=12000 pack.mjs <tier-build-dir> <raw-pack-dir>/stoacity.glb`
   from the Stoa project. Use a different raw output directory for each tier.
   The city packer finishes arena receivers and TreeSpec foliage at this stage.
   For the Medium delivery tool, leave `SUPERSPEC_CITY_TEXTURE_LODS` unset or
   set it to `0` for this raw pack.
4. Run the appropriate delivery tool from SuperSpec. Pass
   `--texture-cache <cache-dir>` to reuse compatible KTX2 encodes.
   The mobile release commands merge atlas pages and prepare draw partitions
   before encoding and streaming KTX2 textures. Measure the entry and all
   files in its companion manifest when checking the delivery budget.
   KTX2 delivery uses the native `superspec-materials` codec. Set
   `SUPERSPEC_MATERIALS` to its path or set `CARGO_TARGET_DIR` to the build
   directory. For mobile delivery without `--gpu-textures`, use `--cli js`
   to replay the JavaScript atlas and image preparation.
   On Windows, use Node 24.16.0 or newer in the Node 24 line. [Native delivery setup](TESTING.md#setup)

   ```text
   node tools/kowloon-export/city-medium-delivery.mjs <medium-raw>/stoacity.glb --out <staged-maps>/stoacity.glb
   node tools/kowloon-export/city-mobile-delivery.mjs <low-raw>/stoacity.glb --preset low --atlas --prepare-clusters --gpu-textures --out <staged-maps>/stoacity.low.glb
   node tools/kowloon-export/city-mobile-delivery.mjs <very-low-raw>/stoacity.glb --preset very-low --atlas --prepare-clusters --gpu-textures --out <staged-maps>/stoacity.very-low.glb
   ```

5. Copy the entries and the files listed in their `.glb.files.json` manifests
   into the intended preview's `public/maps/`. If needed, run Stoa's
   navigation bake and use the matching `stoacity-masonry.json` and
   `stoacity-nav.json` in that preview's `src/net/`. In Klali's map lab, open
   `maps.html?map=stoacity&graphics=medium&platform=baseline`. Change
   `graphics` to `low` and `very-low` to verify their routes. Check the
   relevant façade, planting, or material in the loaded scene and confirm
   that the requested entry contains the expected tier.

In the Stoa tram preview, the staging script had copied the Low GLB into the
Medium filename. The correct URL therefore loaded successfully while losing
Medium balcony supports, drainpipes, signs, and material layers. When those
details disappear after an import, first check which entry the game fetched
and whether its bytes match the staged Medium delivery. If they match, inspect
the packed scene, the baked prototype, and the compiled placement in that
order. The first stage missing the detail identifies where to look next.
Verify that Low and Very Low still meet the map's existing size budget when
replacing a pack.
