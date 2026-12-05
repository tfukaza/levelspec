# Street to lobby

Open `project.studio.json` in World Studio. Select the saved cameras in order. The street and zoom cameras share a position, and the last camera looks back through the entry.

The six-metre-wide concrete promenade continues through a two-metre doorway into the waiting room. The two chairs share the same catalog asset. At the threshold the near chair is within its 12 m transition and the far chair is beyond it. The three entrance trims retain their own visual detail nearby and have a combined distant replacement. The piers and structural lintel own the doorway collision.

For delivery review, bake Game with the authored 128 texels per metre, publish texture pages, and inspect the slab obliquely from the threshold and the far end. The promenade has one physical collider. Its close surface pages should sharpen on approach and its distant pages should use coarser mips. The concrete's pigment changes continuously along the slab according to its recipe. The saved zoom cameras exercise projected coverage, while a project using a metric distance table keeps the same inherited mesh level at both views.
