# ItemSpec build and runtime APIs

The [StudioSpec game engine](studiospec-game-engine.md) implements the build and
runtime split with general game objects and registered component providers.
This document preserves the earlier proposal.

Status: proposal, not implemented (2026-12-08). Runtime details continue in
[ItemSpec interaction in games](itemspec-game-interactivity.md). This plan adds the
build half, the rules connecting the two, and text with fonts.

An ItemSpec object can offer two kinds of API:

- A **build API**, called by the compiler to produce the item. A procedural facade fills
  a footprint and a sign lays out its text. A live edit in the level builder or Studio
  is a build, just like a save or a publish.
- A **runtime API**, called by the game or Super Render while the scene runs. A pool
  takes a splash and a gate opens.

Both are declared with the same versioned interface record. They differ in who runs
them, what they may read, and what they may change.

```jsonc
{
  "format": "itemspec", "version": 2, "id": "fountain",
  "build": { "interface": "superspec.build.footprintFill", "version": 1,
             "context": { "footprint": "host.footprint" }, "config": { ... } },
  "runtime": [{ "id": "surface", "interface": "superspec.water.surface", "version": 1,
                "bindings": { "surface": { "part": "water", "face": "top" } },
                "config": { "maxOffsetM": 0.03 } }]
}
```

## The two kinds

| | Build API | Runtime API |
|---|---|---|
| Called by | the shared compiler during live edits, settled edits and publication, natively and in Wasm | the game or Super Render host, on a fixed tick |
| Implemented by | shared compiler code only | the host, in its own language |
| State | none: a pure function of its declared inputs | the host's, keyed by `(sceneInstance, placementId, componentId)` |
| Reads | parameters, seed, companions such as fonts and images, and the declared **context** | commands and queries from trusted callers, and the immutable delivery records |
| Produces | geometry, parts, attachments, collision, material bindings, text layout, and **runtime bindings** | events and transient per-placement data such as vertex offsets and part transforms |
| Identity | a cache key per output stage, made from every input | n/a; rest data is shared and immutable |

The interface record (name, version, typed signature, units and bounds) lives in
`superspec-types`, and resolved bindings live in `superspec-model`. The build and runtime
signatures share value types and spatial binding types (part, face, attachment, local
box, planar region).

## Build API

### Three callers, one function

| Caller | When it runs | Output it asks for |
|---|---|---|
| Live edit | each drag step or keystroke, in Wasm in the browser | structure and geometry; materials draw through the per-pixel shader |
| Settled edit | on release, save, or an accepted revision | everything up to and including material bakes, collision and runtime bindings |
| Publish | `bake` and game delivery | the settled output, plus lighting, LOD, draw plan and tiers |

All three call the same build. They differ only in which stages they request. A live
edit may approximate. The settled result must be the same natively and in Wasm.
Build APIs may not use code behind the `authoring` feature (the Windows GPU bakers);
that code belongs to publication only.

### Staged outputs

A build returns its output in ordered stages: **structure → geometry → collision and
runtime bindings → material bake**. Each stage has its own key built from its declared
inputs. The session reruns only the stages and parts whose keys changed, extending what
`PreparedItem::rebuild` already does per part. A finish control changes only the bake
stage, and text changes only the text-layout parts.

### Declared context and the dependency graph

A build that reads its surroundings declares those reads in its signature: a host
footprint, a wall's openings, a neighbour's edge, a surface frame. Undeclared reads are
rejected. Every declared read becomes an edge in a dependency graph the editor session
owns:

- a source edit marks its dependents stale, and the session rebuilds them in graph order;
- a newer edit cancels stale work that is still running;
- a failed build keeps the last valid result on screen and reports a source-linked
  diagnostic;
- a cycle is an authoring error reported on the edges that form it.

Context values enter the stage keys as values, never as placement names. Two placements
that see identical context share artifacts.

### Latency budget and fallback

Each build interface declares a live budget: a time target for its live stages, plus
size limits such as vertex, part and glyph counts that are checked before the work runs.
A build that would exceed a limit, or that misses its time target on a measured run,
falls back to a coarser live output (a bounding proxy or the previous valid result) and
reports it. A settled edit and a publish always produce the full output, or fail with a
diagnostic. Measure the budgets separately for cold builds, warm reuse and the binding
and upload steps.

### Implementation

Build interfaces are implemented by built-in Rust generators, plus authored `.item.ts`
recipes in a documented subset that Rust lowers without ever executing them, the way
`.material.ts` works. Host-supplied plugin code is ruled out because live edits must run
the same code in the browser. BuildingSpec stays the coordinator and calls the build APIs
of its kit items (windows, frontages, signs), so a facade edit rebuilds only the parts
it touches.

## Runtime API

The [interaction proposal](itemspec-game-interactivity.md) defines the runtime
contract: data-only interfaces, commands, queries, events, host authority and the water
reference. Additions from this plan:

- Walk mode in the editor runs the registered runtime handlers against the current
  settled build. Drags do not run them.
- A rebuild that changes a runtime binding (for example, the pool outline moves) discards
  that component's runtime state and restarts it from the new rest pose. Runtime state
  never survives a rebuild.

## Rules connecting build and runtime

1. **Build feeds runtime, never the reverse.** The build resolves the runtime bindings,
   such as a wet region or a hinge frame. The build output is the rest pose and the
   fallback when no handler is registered.
2. **A runtime binding changes how the build treats the parts it names.** A part a
   runtime interface can move or deform automatically uses probe lighting and the
   dynamic path: no static light transport, no cross-placement draw-plan merging, and no
   baked shadow contribution. Authors no longer need to remember `dynamic="true"`. Parts
   the interface does not bind stay static.
3. **Physical outputs keep separate owners.** Canonical collision and navigation come only
   from the build. Runtime colliders (a gate leaf) are declared explicitly, stay out of
   static navigation, and are never duplicated by the item's static collision.

## Text and fonts

### Current state

There is no text rendering. Shipped lettering consists of pre-rasterized PNG decals, such
as the Tokyo office entry directory. The `Text` and `Texts` parameter types exist but
nothing lays them out. The plaza markings draw a few hard-coded line glyphs. Leftovers
from the retired font path are listed under [cleanups](#cleanups-found).

### Design

Text is a build capability: the shared compiler shapes and lays out text in both native
and Wasm builds, so editing a sign's words in the level builder is an ordinary live edit.

- **Fonts are companions.** A project or catalog library ships font files beside their
  users, referenced by canonical key with license metadata that permits embedding. The
  caller supplies the font bytes. The library never downloads or reads files; the CLI
  and the browser adapters do that.
- **Shaping and layout in pure Rust**, in a generic module that does not import
  WorldSpec or themes. Candidates to evaluate: `ttf-parser` for parsing, `rustybuzz` for
  shaping (kerning, ligatures, CJK and other complex scripts). Line breaking, alignment,
  fitting to a box, and vertical CJK runs for Kowloon and Tokyo signs are part of the layout
  stage. The layout result is keyed by font bytes, text, size, box and style.
- **Two outputs from one layout:**
  - *Raster text* for painted, printed and backlit lettering. A glyph atlas
    (coverage or MSDF, to be decided by a comparison) is keyed by font bytes, glyph set
    and raster size, never by sign or placement. Glyph quads or a decal-style receiver
    sample it, and MaterialSpec composes it like any other layer so grime and wear still
    apply.
  - *Geometry text* for channel letters, cast plaques and cut metal. Glyph outlines are
    flattened to polygons with holes and extruded through `superspec-geometry`, with
    material slots for face and return. Its triangle budget is declared and its LOD
    follows the [shared directives](../LOD.md#shared-authoring-and-review-directives).
- **Budgets:** atlases hold only the glyphs that the project's texts use. There are
  per-project limits on atlas bytes, glyph count and per-item text length (the existing
  256-byte `Text` limit stays). A CJK project must not ship a whole font atlas.
- **Fallback:** a missing glyph uses a declared fallback font and then a visible notdef
  box, and reports a diagnostic with the text's source location. It is never silently
  dropped.

## First version and acceptance

One item of each kind, exercised through the ordinary authoring, build and runtime
entry points:

1. **Fountain**: a `footprintFill` build API over a concave basin with an island, plus the
   `superspec.water.surface` runtime API. Editing the outline in the level builder
   rebuilds only the basin and restarts its runtime state. The basin's water part is
   automatically dynamic and its surround stays static.
2. **Sign**: a text build API with raster and geometry variants. Typing in the
   inspector updates live within the declared budget. Two signs with the same font and
   glyph set share one atlas. A Japanese vertical sign lays out correctly, and a missing
   glyph reports a diagnostic.
3. Native and Wasm produce the same settled records. Old `version: 1` items keep working
   unchanged. Live-edit timings are recorded separately for cold, warm, binding and upload.
4. Verify in the Test Scene and in game delivery for the affected tiers, following
   [the map update workflow](../WORLDSPEC-WORKFLOW.md). Tests check behaviour, not
   golden captures.

## Open decisions

1. The `.item.ts` subset: what it allows beyond today's JSON expressions (loops over
   context, calls to generator functions), and whether JSON items stay a first-class
   source or become generated output.
2. Raster glyph technique: coverage atlas at the sign's texel density versus MSDF for
   close-up sharpness. Decide by comparing at the intended viewing sizes.
3. Whether the live budget is one global target or a value per interface.
4. Which fonts ship in the standard library for Latin, Japanese and Chinese, and how
   their licenses are recorded.

## Cleanups found

- `docs/plans/offline-authoring.md` still describes the font download and glyph
  rasterizer that the v0.1 cutover removed.
- `FontSpec` in `crates/engine/src/materialspec/authoring/source.rs` is unused.
- The `"lettering" => "builtin:lettering"` alias in `crates/engine/src/authoring/item.rs`
  points at a catalog entry that no longer exists.

Record these in [untangle-codebase](untangle-codebase.md) when they are fixed.
