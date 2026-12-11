# ItemSpec interaction in games

The current implementation uses [StudioSpec worlds and components](studiospec-game-engine.md).
This document records the original ItemSpec proposal.

This is the runtime half of [ItemSpec build and runtime APIs](itemspec-apis.md), which also covers build APIs, live edits and the rules connecting the two.

This proposal starts with a bounded water surface that deforms when game objects contact it. A hinged gate tests whether the same asset-to-game contract serves a prop with different state and physics.

## Current behavior and decision

ItemSpec v1 resolves reusable geometry, materials, named attachments, placement, collision, and provenance. Mesh artifacts can be shared across placements with separate identities and transforms. In the Calm Water prototype, the GLB carries baked color and normal maps, and Super Render animates the surface normals and painted highlights. The prototype’s top-only Water Surface item contributes no solid collider. A native AML `water` element resolves a profile and level and participates in the existing sampled navigation checks, which use evidence from the bed and obstacles. [ItemSpec output](../../crates/engine/src/itemspec/definition/output.rs) · [Placed model](../../crates/model/src/instances.rs) · [Water validation](../../crates/engine/src/validation/water.rs) · [Export contracts](../EXPORTS.md)

Let an ItemSpec object declare the API it offers through an optional, versioned interface. The project supplies signatures, bindings, and bounded configuration. A trusted game adapter implements the interface and owns mutable state. MaterialSpec continues to provide pigment, clarity, reflection, and fine shading ripples. For water, the game computes local height changes that displace the rendered surface vertices and can be sampled by gameplay. The authored still mesh remains the GLB fallback.

## Evidence from existing systems

| System | Observed design and implication |
| --- | --- |
| Unreal Water | A Water Body owns its surface and wave inputs. Custom bodies can use a custom mesh, exclusions affect water queries, and a separate buoyancy component applies the result to a rigid body. Preserve the authored wet boundary in both simulation and rendering, and keep actor response in the game. [Water bodies and exclusions](https://dev.epicgames.com/documentation/unreal-engine/water-body-actors-in-unreal-engine) · [Buoyancy component](https://dev.epicgames.com/documentation/unreal-engine/water-buoyancy-component-in-unreal-engine) |
| Unity HDRP | Water deformers have a bounded region and count. A separately enabled CPU query projects positions onto water with optional deformation. Budget the deformation workload explicitly and test consistency between surface rendering and queries. [Water deformers](https://docs.unity.cn/Packages/com.unity.render-pipelines.high-definition%4015.0/manual/WaterSystem-waterdeformer.html) · [Surface query](https://docs.unity.cn/Packages/com.unity.render-pipelines.high-definition%4017.0/api/UnityEngine.Rendering.HighDefinition.WaterSurface.html) · [Query parameters](https://docs.unity.cn/Packages/com.unity.render-pipelines.high-definition%4017.3/api/UnityEngine.Rendering.HighDefinition.WaterSearchParameters.html) |
| Rare, *Sea of Thieves* | Rare describes displaced ocean geometry and a separate GPU shallow-water simulation. It supplements the latter with depth projected onto stream and waterfall meshes to make nearby objects affect the water appearance. For calm pools and rivers, use a local bounded response and retain a separate fine surface treatment. [Rare’s SIGGRAPH 2018 talk, sections 1.1 and 1.2](https://history.siggraph.org/wp-content/uploads/2022/09/2018-Talks-Ang_The-Technical-Art-of-Sea-of-Thieves.pdf) |
| Godot and glTF | glTF provides `extras` for application data. Godot’s `GLTFDocumentExtension` receives node JSON alongside the imported node and can bind the game’s components during import. `KHR_interactivity` is a ratified graph format. Keep this capability record independent so each game can bind its own physics and authoritative state, and consider a graph mapping later for suitable presentation events. [glTF extras](https://registry.khronos.org/glTF/specs/2.0/glTF-2.0.html#extras) · [Godot import hooks](https://docs.godotengine.org/en/stable/classes/class_gltfdocumentextension.html) · [Khronos extension registry](https://github.com/KhronosGroup/glTF/blob/main/extensions/README.md) |

## Authoring and delivery contract

### Project-owned interfaces

An interface is a data-only companion supplied with the project. The shared compiler reads it to validate item declarations and emit a normalized contract. A game SDK consumes that same contract to generate typed calls or to check an existing adapter. An interface defines commands that request state changes, queries that read a snapshot, and events that report state changes. Start with bounded numbers, booleans, enums, fixed-size vectors, and closed records assembled from those types. Every numeric constraint and unit belongs to the signature. Names in a project namespace can be introduced in project files.

For example, a project can declare `garden.gate` independently of SuperSpec's built-in spatial bindings.

```json
{
  "interface": "garden.gate",
  "version": 1,
  "bindings": { "movingPart": "part", "pivot": "attachment", "leafCollider": "localBox" },
  "config": {
    "openDegrees": { "type": "number", "min": -180, "max": 180, "unit": "deg" },
    "travelSeconds": { "type": "number", "min": 0.1, "max": 10, "unit": "s" },
    "initialOpen": { "type": "boolean" }
  },
  "commands": { "setOpen": { "args": { "open": { "type": "boolean" } } } },
  "queries": { "state": { "args": {}, "result": { "type": "enum", "values": ["closed", "opening", "open", "closing", "blocked"] } } },
  "events": { "blocked": { "fields": { "angleDegrees": { "type": "number", "min": -180, "max": 180, "unit": "deg" } } } }
}
```

Add custom interfaces through project companions and register their implementations in the game. The generic compiler validates the interface shape, configuration, and spatial binding types, such as a part, attachment, local box, or planar region. The handler ships with the game in its own engine language, where it can call the game’s physics API. Compiler parity means native and Wasm validate and emit matching records. A game adapter only needs the targets that game runs on.

### Asset declarations and export

An opt-in ItemSpec `interactions` array assigns an interface to an item-local component ID and supplies concrete bindings and configuration. Each selector resolves during compilation with existing part, face, or attachment identities. A shared reference interface named `superspec.water.surface` and the project-owned gate would be assigned as follows.

```json
{
  "id": "surface",
  "interface": "superspec.water.surface",
  "version": 1,
  "bindings": { "surface": { "part": "water", "face": "top" } },
  "config": { "maxOffsetM": 0.03, "waveSpeedMps": 0.75, "decaySeconds": 1.2 }
}
```

```json
{
  "id": "gate",
  "interface": "garden.gate",
  "version": 1,
  "bindings": {
    "movingPart": "leaf",
    "pivot": "hinge",
    "leafCollider": { "center": [0.6, 0, 0.7], "size": [1.2, 0.06, 1.4] }
  },
  "config": {
    "openDegrees": 90,
    "travelSeconds": 0.8,
    "initialOpen": false
  }
}
```

For a polygon pool, the `planarRegion` binding can read the generator’s footprint and holes from evaluated inputs. An opt-in AML `<water interaction="superspec.water.surface">` supplies that binding from the existing compiled profile, datum and placement. AML water retains its sampled navigation participation. A visual ItemSpec placement supplies its declared runtime surface. Both bind the same calm-water material through ordinary material slots or AML material declarations. Compile the topological region once and carry its validated loops forward. Draw triangles and collision retain their own owners.

Put the common interface, value, and spatial binding types in `superspec-types`, and resolved placement bindings in `superspec-model`. The exporter serializes an optional `scenes[].extras.superspec.interactions` object with an envelope `version: 1`, a table of normalized interface declarations, and placement entries referencing that table by name and version. Each entry includes the stable scene object ID, component ID, resolved configuration, and typed bindings. Water carries a rest frame and the footprint’s two-dimensional metre loops, plus references to visible surface nodes or primitives. The gate carries a hinge frame and moving part. Resolve node indices after final delivery filtering and reindexing. A game export requiring a capability fails when its required binding cannot be expressed. The GLB contains the interface data and ordinary meshes and PBR materials. The host supplies all executable code.

A renderer or game receives geometry and simulation configuration once per placement. Matching immutable resources can be shared, while state is keyed by `(sceneInstance, placementId, componentId)`. Existing source without the optional field retains its current path. Authors using interactions need an updated compiler because older strict ItemSpec parsers reject unknown fields. The host matches an exact interface name, version and normalized signature before activation. A change to the signature or its meaning requires a new version. A host can register several versions explicitly. A missing implementation, unsupported version, or signature mismatch preserves the rest pose and reports the affected placement. If a level’s trusted manifest requires the capability, loading fails before starting play.

## Host calls and authority

The game registers its implementations at startup and admits matching scene entries as opaque typed handles. The trusted host controls which capabilities the scene can activate, assigns caller identity, and grants command permissions. Reviewed native code, engine scripts, and plugins can implement interfaces inside the game on the same terms as the game’s other code. The asset import path accepts bounded data and resolves handles against implementations the game already trusts. This lets different projects use their own language and physics engine while sharing the authoring and export format.

The first-party water API offers an `addImpulse` command and a `sampleSurface` query. Command admission queues work for a fixed tick. Queries read an accepted snapshot and never advance it. Renderers read the same snapshot. A surface query returns a point, upward normal and surface velocity or `outside`. `addImpulse` is available to trusted contact systems. A foot entering the surface or a game projectile intersecting it can submit the same command at the world-space contact point. A raycast can intersect the water’s query surface even though its render mesh has no solid collider. Each game decides whether the projectile continues. A foot contact might produce the following host SDK calls.

```ts
const water = scene.interactions.require(WaterSurfaceV1, basinPlacement, "surface");
water.addImpulse({ pointWorld: contact.point, radiusM: 0.18, strengthM: 0.01 },
  physicsCommands.at(nextTick, contact.sequence));
scene.interactions.step(nextTick);
const surface = water.sampleSurface({ pointWorld: floatProbe }, nextTick);
```

The game decides how to use the sample for flotation and whether to generate audio, particles, or network messages. For the custom gate, a game interaction system can authorize `setOpen`, read `state`, and receive a `blocked` event after the collider sweep. An event is an observation from the registered handler. Connecting it to dialogue or another command remains host code. The same caller and lifecycle rules apply to either interface.

The gate’s `pivot` attachment supplies the hinge origin and axis. `leafCollider` is an explicit box in leaf-local metres, transformed with the visible leaf at every tick. Author the posts independently with static collision and place the leaf with ItemSpec collision `none`. This prevents duplicate colliders when activating the binding. Save the gate’s current angle and target through the game’s state API. The water’s short-lived impacts can be replayed from admitted commands and expire on scene unload.

## Water geometry and simulation

**Mesh-based pool or level river.** A drawn outline with optional holes, or a Water Surface item footprint, supplies an exact rest surface. The adapter activates its bound mesh, tessellates the wet surface where needed, and displaces the new vertices. The reference prototype uses this workflow. The same mesh and calm material can render as a flat surface in any glTF viewer.

**Engine-generated river.** A project with a spline-based river can own its guide, width, profile and surface generation in the engine. Its adapter registers the same water interface for callers and projects queries against the engine’s generated domain. If the river is authored with a SuperSpec water placement, bind that stable placement to a project-owned engine Water Body and use the portable level profile as its rest fallback. A level engine-generated river can qualify as a v1 replacement when its wet boundary, height, holes, and queries agree with the declared region. An engine-only sloping river can expose the same game API through its own registry. Serializing a sloping river as SuperSpec geometry requires a future spatial binding that can describe its height and domain. [Unreal spline water bodies and custom meshes](https://dev.epicgames.com/documentation/unreal-engine/water-body-actors-in-unreal-engine)

1. **Use one frame.** In the model, use an origin on the level surface with orthonormal metre axes U/V and world up. Serialize the frame in the delivered scene’s Y-up basis once, equivalent to domain `[x,y,z] → [x,z,-y]`. The loops keep their local UV values. The importer applies its scene transform once and converts points or directions with the appropriate transform. Transform and validate profile vertices at compile time, including ItemSpec resize. V1 runtime movement permits translation and yaw. Report runtime pitch, roll, scale, or reflection before admitting the water handler.
2. **Establish where the water exists.** Use a broad-phase bound and then the validated outer ring minus its holes. Treat the shore and hole boundaries as closed constraints with the rest height. Reject impulses inside holes, outside the outer ring, or without a valid contact. Tessellate only constrained triangles inside the wet domain and preserve all boundary edges. Enforce a mesh budget and use the compiler’s normal diagnostic path when the active mesh cannot meet it. Reuse the sampled navigation surface and independently authored bed and bank colliders. Water rendering does not become a rigid body. Game systems derive submerged response from water queries plus their own collision evidence.
3. **Compute a small displacement field.** Begin with short, exponentially damped radial wave packets, injected at admitted contacts and propagated across the wet region. Pin the field to zero with a narrow shore fade at outer and hole boundaries. Bounds widen vertically by the authored maximum offset. Set a per-surface active impulse cap of 16 for the reference prototype and a fixed 60 Hz simulation clock. Expire old packets by age and drop the weakest packet first when full, breaking ties by sequence. Clamp total offset to `maxOffsetM`. This method models short-lived, visually local disturbances. Reflected shore waves, flow around islands, and sustained wakes need a domain-aware solver if later gameplay calls for them.
4. **Apply displacement to rendered vertices.** Evaluate the same sampled field for render geometry and game queries in the first prototype. Draw the active mesh with vertex positions offset along up. Derive its normal from the deformed geometry, retain fine MaterialSpec ripples, and leave the shared rest mesh and its UVs immutable. A CPU reference can update per-placement vertex buffers and use barycentric height samples over those triangles. A GPU implementation can evaluate the same per-vertex field and interpolate query heights on the CPU with a measured tolerance. Lighting uses the moving receiver’s probe or runtime path. Far views may switch to the still geometry while authoritative sampling and the fixed-tick simulation continue. Apply the mesh and texture cost checks before shipping distance variants. [Shared LOD directives](../LOD.md#shared-authoring-and-review-directives)

The compiler treats source declarations as untrusted data. Validate unique IDs, known interface declarations, finite bounded values, loop topology, transform constraints and aggregate counts. The game repeats admission checks on delivery records, including signature and resolved node ownership, before allocating mutable state or attaching a handler. Reject unauthorized, stale, duplicate or over-budget commands. Scope handles to the loaded scene generation. A save or network message carries game-authorized state and version information. Rest geometry, material assets and the interaction manifest remain immutable during gameplay.

The prototype’s `waterOptics` operation reconstructs the distance from each rendered water fragment to the first opaque surface along the view ray. A future displacement adapter should supply the displaced vertex position and perturbed normal to this same material, so contact ripples also affect the reflection direction and the measured optical path. Gameplay height and impulse queries still use the surface simulation in local metres.

## Implementation and acceptance sequence

1. **Round-trip the contract.** Add the typed records and validate a compact concave pool with an island, a fountain using the ItemSpec, a second differently placed fountain, and a gate with a project-owned interface. Load the gate declaration from the project and generate its host call types without any gate-specific compiler code. Verify identical normalized records from native and Wasm, both visual and gameplay identity after export, and intact collision/navigation and rest appearance in a metadata-blind viewer. Verify old assets, missing or mismatched bindings, malformed values, unsupported versions and missing host implementations.
2. **Prove deformation.** Run the reference game adapter with repeatable contacts and fixed ticks. Verify a crest travels, displaces mesh vertices in capture and depth, and agrees with `sampleSurface` within 1 mm on the reference meshes. Check a still frame, a bank, an island, and a rotated and translated placement. A contact in one pool must leave the other still. Confirm a platform above a pool, unfamiliar bed depth, and the pre-existing route validation retain their behavior. Record active vertex count, draw count, median/p95 update time and bundle bytes before and after.
3. **Integrate with a game.** Import the same GLB into a Godot test game using a registered `GLTFDocumentExtension`, bind both water and gate through stable records, and drive one water impact and one blocked gate motion through the game’s ordinary contact and command paths. Verify replay, removal, reload, LOD and a legacy GLB in the consumer. Prototype Unreal or Unity mappings when a game uses those engines. Match footprint clipping and height query semantics even when an adapter uses the engine’s native water simulation. Keep authored maps and integrated fixtures in LevelSpec or the game harness and update distribution pins after review.
