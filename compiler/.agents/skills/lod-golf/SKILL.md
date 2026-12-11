---
name: lod-golf
description: Author and compare cheaper levels of detail for SuperSpec assets and assemblies. Use when reducing triangles, texture cost, material bindings or draw calls, tuning a LOD tree, or deciding which visual losses are acceptable at a transition.
---

# LOD golf

Use the [shared LOD directives](../../../docs/LOD.md#shared-authoring-and-review-directives) and the [LOD golf workflow and commands](../../../docs/LOD.md#lod-golf). Work from the owning MaterialSpec, ItemSpec, TreeSpec, BuildingSpec, or AML assembly.

For repeated props, façade bays, and distant building shells, use the [assembly optimization reference](references/assembly-optimization.md) to choose a hierarchy, preserve material bindings and draw order, and verify savings in the delivered scene.

Find what costs a frame at the intended viewing size. A decimated chair can retain every material draw. A merged group can prevent a nearby chair from switching independently. Try separate geometry, finish, or grouping changes before combining them. Compare the visible part of a saved image as well as the whole frame so a small object cannot disappear into the average.

Keep a candidate when the measured savings justify the visible change on the target device. Record the change you chose to accept, its worst observed view, and the condition that selects it. Use project-specific budgets. A cheap single-level asset can be the best result.
