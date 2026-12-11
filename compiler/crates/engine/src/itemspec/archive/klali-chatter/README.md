# Klali Chatter

An ItemSpec game-prop rebuild of Klali's `public/own/guns/t2/chatter.glb`.
The geometry and its runtime companions ship under `@standard/props/`. Loading the item
does not require Klali, LevelSpec, Blender or the modeling harness.

`@standard/props/chatter.item.json` binds `chatter.glb` to `chatter-finish.material.ts`.
Frame color, slide color and shallow brush relief remain editable finish parameters.
The finish keeps subtle pigment variation and lengthwise brush normals, with a
separate fine molded grain. Collision is explicitly `none`.

`chatter.blend` is the editable geometry source. Significant exterior parts are
named separately; the continuous molded frame, guard and grip share a connected
surface. Their contours and cross-sections were developed as individual component
studies before assembly. Blender's base palette supports modeling review; the
production finish is authored in MaterialSpec.

`build-chatter.py` rebuilds the mesh and editable source without sibling-project
dependencies. From the SuperSpec root, using Blender 4.5:

```powershell
& 'C:\Program Files\Blender Foundation\Blender 4.5\blender.exe' --background --python crates/engine/src/itemspec/archive/klali-chatter/build-chatter.py -- generated/klali-chatter/rebuilt
```

Review regenerated geometry before replacing the source artifacts. Blender may
produce minute tangent-rounding differences between otherwise equivalent rebuilds;
the frozen GLB is the delivery source. UV U follows each part's long direction with
a 0.25 m tile scale. Blender authoring uses meters and Z-up; GLB export uses glTF's
Y-up convention, which the importer adapts to the shared model.

| GLB slot | Finish |
| --- | --- |
| 0 | Tan molded frame and guard |
| 1 | Dark molded grip fields |
| 2 | Graphite upper |
| 3 | Satin front rim |
| 4 | Dark controls, sights and trigger |
| 5 | Sight marking, source fallback |
| 6 | Recess shadow, source fallback |

The original design combines [CZ P-10 C proportions and frame detail](https://commons.wikimedia.org/wiki/File:CZ_P-10_C_left.jpg),
[opposite-side detail](https://commons.wikimedia.org/wiki/File:CZ_P-10_C_right.jpg),
[VP9 grip volume and texture-field layout](https://www.sportsmansoutdoorsuperstore.com/prodimages/alt_images/VP9-9mm-FDE.jpg),
and [FN 509 exterior plane and edge hierarchy](https://fnamerica.com/products/pistols/fn-509/).
The two Wikimedia photographs are by Land68, CC0. Reference photographs are not
embedded in the asset.

Intentional design departures include the dark Chatter grip fields, a single
shallow closed front inset, original CHATTER lettering and combined exterior
styling. This is not an exact replica of any reference specimen. Unseen surfaces
are artistic interpretations.

Native and Wasm ItemSpec validation covers the actual material-bound asset,
decoded export geometry and texture-pixel agreement, glTF validation, and a finish
edit that preserves geometry. Independent source, detail and saved-mesh wireframe
reviews are archived in the sibling modeling harness's `projects/klali-chatter`.
The review and generated delivery files are authoring evidence, not dependencies
of this item.
