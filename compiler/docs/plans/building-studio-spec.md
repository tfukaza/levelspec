# BuildingSpec and StudioSpec overhaul

See [StudioSpec game engine](studiospec-game-engine.md) for the current object,
construction plugin and publication design. This document describes the previous
division of responsibilities.

The [building part reuse design](building-part-reuse.md) covers how these generators share geometry and finishes through receiver baking, component LOD and GPU submission.

StudioSpec is the main workspace for authoring and previewing a level. Select a
building in the assembled viewport, open its AML, and see edits regenerate the
building in place under the level's lighting and alongside the rest of the set.
Use the same workflow for materials, items, foliage and lighting. Each spec
keeps its source format and compiler. StudioSpec connects their editors to one
project and one live viewport.

BuildingSpec turns AML into authored and procedural architecture. It selects the
building theme and applies its construction rules, kits, finishes and dressing.
StudioSpec assembles the finished set from BuildingSpec output, independently
placed assets, imported meshes and lighting. It can build navigation for the
assembled set when the caller requests it. A StudioSpec scene can consist
entirely of imported or explicitly placed assets.

```mermaid
flowchart LR
    Edit[StudioSpec in-context editors] --> AML
    Edit --> Assets
    AML[AML architecture] --> Building[BuildingSpec]
    Themes[Building theme definitions] --> Building
    Libraries[Asset libraries] --> Building
    Libraries --> Studio[StudioSpec]
    Building -->|Architecture contribution| Studio
    Assets[Custom meshes, items, foliage, lighting] --> Studio
    Studio -->|Final canonical collision| Nav[Optional navigation and checks]
    Studio --> Model[Shared scene model]
    Nav -->|Navigation and findings| Model
    Model --> Preview[Native and browser preview]
    Model --> Export[Exporter]
```

## Edit in the assembled level

Open an AML scene with its companions or reopen a saved StudioSpec project. The
viewport shows the assembled level, with a scene hierarchy for selecting objects
and an inspector for editing them. Use source provenance to open the AML that
owns a selected building or generated part. Open the referenced item, material
or foliage definition from the same selection. Edit lighting from the level's
active profile. Keep the spec editors available for focused asset work and
reuse their existing source editors and parameter controls in StudioSpec.

| Source | First in-context workflow |
| --- | --- |
| BuildingSpec | Select a building, edit its AML footprint, dimensions or theme selector, and see the rebuilt architecture at its actual placement. Use the linked AML diagnostic range when an edit fails. |
| MaterialSpec | Pick a surface or an item slot, edit a recipe or exposed parameter, and see it on the actual receiver with the level's lighting, texture scale and surroundings. |
| ItemSpec | Select a placed item, edit its definition or placement parameters, and see the result at its authored transform. |
| TreeSpec | Edit a tree or grass definition or its placement and see it among the level's other foliage and geometry. |
| LightingSpec | Edit the active lighting profile or its effects and see the level respond from the current camera. |

Distinguish editing a shared definition from changing one placement or receiver.
A definition edit previews all of its dependent uses in the project. An instance
override applies to the selected placement or binding. Show which source or
override will receive the change before saving. Keep unsaved edits in the project
session. Save changes explicitly to project sources and use a project-local copy
when editing a shipped library definition.

Use the same compilation, dependency resolution and scene composition for the
viewport and a full build of the same source snapshot. Keep the camera and
selection when their targets survive. Route edits through the shared session and
its existing asset and artifact caches. Debounce typing, cancel superseded work,
and update affected contributions when they are ready. Keep the last accepted
scene visible on errors and attach diagnostics to the source that caused them.
Use the existing render path and graphics profiles. Mark provisional results,
including stale baked lighting, until the matching build or bake has finished.
Run navigation and delivery bakes on demand so they stay off the editing path.

## Ownership and handoff

| Owner | Responsibility |
| --- | --- |
| BuildingSpec | AML architecture compilation using the shared parser and typed physical stages. Selects and runs the theme, resolves its semantic roles and generation inputs, and produces buildings, sites and architecture-attached dressing. Owns generated architecture collision and structural findings. |
| StudioSpec | Owns the project workspace, in-context editors and accepted preview revisions. Places architecture, independent items, foliage and custom meshes, applies lighting and set overrides, and assembles the final model. Admits explicitly authored collision and owns scene-level validation and optional navmap calculation. |
| Shared specs and infrastructure | MaterialSpec, ItemSpec, TreeSpec and LightingSpec compile their own inputs. Catalog and asset services resolve keys and companions. The model owns portable scene records. Geometry and navigation kernels remain reusable, and Exporter consumes the model directly. |

Start with an internal Rust handoff built on `superspec-model`. Pass the render
and physical contributions in meters, right-handed Z-up, with stable IDs,
frames and attachment points, source provenance, declared navigation metadata,
material and asset dependencies, structural findings, and resolved optional
scene defaults. Reuse existing model records and move geometry buffers through
the handoff. Keep resolved AML state, compiler maps and theme internals on the
BuildingSpec side. Keep studio placement, final collision admission and
navigation orchestration on the StudioSpec side. The handoff stays in process
for the first cutover.

The existing AML entry point still takes a whole document. Prepare it once and
route architecture and scene declarations through explicit adapters. Theme-bound
placements and bindings leave BuildingSpec as generated contributions or
concrete requests. Standalone placements leave source preparation with their
explicit references and resolved frame information. StudioSpec owns global
placement and binding, including spatial inputs for any effect that needs the
assembled context. Theme-specific receiver queries stay behind BuildingSpec's
typed physical adapter.

For the first release, continue to accept GLB custom meshes through the existing
import path. A visual import contributes render geometry, and a separately
authored proxy can contribute collision. Preserve the current AML error for
`<visual-mesh collidable="true">`. Carry render visibility, canonical collision,
structural findings and navigation status independently. Run the requested
navigation checks against the accepted, composed collision with the declared
movement profiles, markers and links. A skipped pass retains `not-run`; a
completed sampled pass retains `sampled` and its findings. A physical edit
invalidates the affected results, while a render-only edit preserves results
for the same physical inputs. The current audit expects architectural context.
Give it the collision and movement inputs from the assembled set, with explicit
StudioSpec settings or existing defaults available for sets built without AML.

Future set elements such as particle emitters belong to StudioSpec. They can
use scene transforms and attachment points. Define their records and renderer
behavior when the first effect is implemented.

## Building themes and asset libraries

A BuildingSpec theme is a selected definition of generation policy. It chooses
a construction strategy or kit, binds semantic roles to material requests and
item or foliage references, supplies parameter presets, and may suggest a
lighting profile. Keep bespoke procedural code and its state with the selected
BuildingSpec adapter. Reuse the compiled adapter seam and the existing Standard
role bindings to establish this contract.

An asset library is a namespace of source keys. BuildingSpec themes can refer
to any available library by explicit key. For example, the Standard Photographic
preset selects `@standard/concrete/photographic.material.ts`,
`@standard/window/courtyard-window.item.json` and
`@standard/trees/street.tree.json`. `@standard` is the shared library namespace.
The Standard edition is the set of libraries and BuildingSpec themes shipped
together. Theme selection stays independent of both the library namespace and
the physical directory that supplies it.

Catalog indexing should consume an explicit library-to-directory inventory
shared by the Rust catalog, browser tooling and package checks. Preserve
existing public keys, aliases and companion-relative resolution even when a
source moves. A library directory can ship without a BuildingSpec theme, and
multiple themes can use the same sources. MaterialSpec, ItemSpec, TreeSpec,
LightingSpec and StudioSpec receive versioned asset references, concrete
parameters and settings. BuildingSpec alone interprets theme names, role
fallbacks and theme presets. Preserve existing override precedence at the
boundary, including explicit placement values and lighting overrides.

## Migration order

1. **Capture a parity baseline.** Inventory the AML compile, asset discovery,
   preview, saved project, validation, layout proposal and delivery callers in
   native, Wasm and LevelSpec. Capture supported Standard and Kowloon Archive
   behaviors, including implicit selectors, collision-only builds, error order,
   preview rejection and public asset keys. Record pre-existing failures against
   the baseline. Use the shared Test Scene, shipped starters and archive fixtures
   inside SuperSpec. Keep authored map acceptance in LevelSpec. Measure the
   existing edit-to-viewport time before changing the live update path.
2. **Extract BuildingSpec from the existing stages.** Move theme selection and
   generative policy behind the architecture contribution. Keep private physical
   lowering and the explicit `architecture::kowloon` receiving-surface adapter.
   Keep the Kowloon `<city><building>` path on
   `@kowloon/building/building.item.json`. Separate source-profile registration
   from the choice of generation policy. Use one resolved theme decision for
   companion discovery and compilation. Route layout proposals through their
   architecture producer and route checks through StudioSpec, with no reverse
   build dependency. Compare existing outputs through the current entry points.
3. **Deliver the in-context AML workflow.** Move final composition, scene
   lighting, explicit placements, live preview and the call to the current
   sampled audit under StudioSpec. Start with the existing AML editor and
   preview. Make selection in the assembled StudioSpec viewport open the
   corresponding AML and apply edits in place. Translate `<visual-mesh>`,
   currently lowered as a render patch, and the saved project composition path,
   including legacy `themePresets`, at their source adapters. Preserve transform,
   visibility, material and provenance behavior. Exercise StudioSpec with just a
   custom mesh, then with architecture, custom mesh and an explicit proxy. Keep
   geometry and render checks free to run without navigation, and run the legacy
   validate and publish flows with their current audit requirements.
4. **Bring the other spec editors into the same workspace.** Add in-context
   MaterialSpec and ItemSpec editing, then TreeSpec and LightingSpec. Open a
   saved composition containing AML and independent assets in both authoring
   hosts. Verify definition edits, placement overrides, save and reopen, and
   native and Wasm preview parity. Use one assembled level for the workflow
   across all four specs.
5. **Prove independent theme policy and library ownership.** Migrate the library
   inventory while preserving keys and package availability. The existing
   Standard presets supply roles for authored placements. Add a small
   procedural building fixture using existing kit pieces and a test library
   to exercise a BuildingSpec theme that selects a construction rule, uses
   `@standard` assets, and draws companions from a second library. Build the same fixture with two theme definitions and
   check the generated parts and placements, the expected theme-specific
   differences, repeatability at the same seed, and exact companion admission.
   Run the same catalog assets in standalone spec workflows with no theme loaded.
6. **Cut over maintained consumers.** Keep AML v1, native and Wasm entry points,
   packet/update formats, published GLB extras and existing CLI actions stable
   through the split. Move internal callers to the canonical owners and retire
   WorldSpec implementation paths once their maintained consumers pass. Update
   current docs and architecture checks, including the source distribution and
   LevelSpec acceptance workflow. Update pins only after review of the
   corresponding implementation.

Use the [build stages](../../crates/engine/src/construction/build.rs)
and [shipped selector](../../crates/engine/src/worldspec/shipped.rs) for the
first split. StudioSpec owns the [saved project composer](../../crates/engine/src/studiospec/authored.rs),
[preview revision state](../../crates/engine/src/studiospec/preview.rs) and
[audit gate](../../crates/engine/src/studiospec/audit.rs). Reuse the
[AML editor](../../editor/main.ts) and the [existing spec authoring controls](../../editor/studio/main.ts)
through the [shared compiler host](../../editor/compiler-host.ts). Compare
the [Rust catalog index](../../crates/catalog/build.rs) and
[JavaScript library index](../../tools/libraries.mjs) when extracting the
shared inventory.

## Acceptance

- Compare legacy packets and exported artifacts to the milestone baseline for
  matching inputs. Verify Standard and Archive profile behavior, frozen seeds,
  physical hashes, material scales and LODs, asset identities and diagnostics.
  Check that native and Wasm resolve the same sources and produce equivalent
  packets and navigation reports through ordinary host entry points.
- In both authoring hosts, select architecture in the assembled Test Scene and
  edit its AML while the import and other placements stay visible. Enter invalid
  AML, follow the diagnostic to its source, then fix it. Check that the latest
  valid edit appears in the same camera view. Repeat with a procedural building
  for the BuildingSpec theme milestone.
- In one project, edit materials, items, foliage and lighting and inspect the
  changed receivers and placements in the assembled viewport. Use two placements
  of one definition to verify shared edits and per-placement overrides. Save,
  reopen and compare the resolved scene and bindings with a fresh full build of
  the same sources. Compare the settled viewport to delivery under matched
  camera, lighting and graphics settings.
- In the shared Test Scene, move a visual import and verify that the silhouette
  changes while collision and sampled navigation stay the same. In a focused
  physical fixture, move the proxy into a sampled route and verify the expected
  clearance or connectivity finding. Run a no-audit preview and confirm its
  status. Check missing-companion recovery, cancellation and revision
  supersession with the existing preview protocol.
- Verify that editing only set dressing can reuse building artifacts and that
  changing a theme rule or companion invalidates its dependents. Preserve the
  distinction between source, artifact and placement identity and the existing
  cache and publication lifecycle. Compare time to first visible update and to
  settled preview for warm AML, material, item, foliage and lighting edits.
- Enforce the dependency direction with `npm run check:architecture`.
  StudioSpec can call BuildingSpec's public boundary and cannot reach concrete
  theme modules. BuildingSpec cannot depend on StudioSpec. Generic specs, session
  bookkeeping, assets and runtime stay independent of both coordinators. Keep
  standalone model/export and isolated SuperSpec builds in the checks.
- Register new checks in `tests/suites.mjs`. For render changes, run
  `npm run test:render:smoke` first with the shared Test Scene. Follow with
  affected feature smoke and full checks, native and Wasm consumer checks, and
  LevelSpec sample-map and game delivery checks for affected graphics tiers.
  Run the workspace suite once at the reviewed cutover. Apply the
  untangle-codebase review after each finished implementation milestone and
  record the results in [the cleanup log](untangle-codebase.md).
