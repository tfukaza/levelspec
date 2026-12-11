# Tips to port into the 3D modeling harness

Lessons from building the Klali K-09 pistol and K-24 rifle (2026-11) with the
sibling `3d-modeling-harness` (`reference-3d-modeling` skill). Port them into the
harness skill references (suggested targets in brackets), then delete this note.

## Reference research [reference-modeling.md, schematic-workflow.md]

- **Look up real counterparts for every part the concept doesn't define.** A
  concept usually fixes one profile. Widths, cross-sections and the unseen views
  that are guessed read as wrong even when the silhouette matches (the K-09 guard
  was an 18.8 mm flat paddle; real compact pistols are about 16 mm). Collect
  published dimensions and top, front, rear and underside views per component
  before building, and give the same packet to builders and critics.
- **Real proportions beat the concept where they conflict ("match real guns").**
  The concept still governs style and massing. Record every departure in
  `project.json` `approvedDepartures` with its reference. Gate the side
  silhouette twice: overall IoU, and IoU with the approved corrected regions
  excluded (≥ 0.99).
- **Check real shape and curvature, not just dimensions.** The K-24 magazine hit
  the right sizes but traced the concept's bowed, S-like outline. A real curved
  magazine has a straight upper section, then sweeps forward toward the muzzle in
  one steady arc, with the front and back edges parallel and the floorplate square
  to the body.
- **Ask before downloading reference images.** When downloads aren't approved, a
  text-only measurement packet (dimensions with source URLs) still works.

## Detail density [evaluation.md macro-to-detail gate, assembly-modeling.md]

- **Match detail density across a prop family.** The K-24 r02 read "coarse and
  light on details compared to the handguns": the rifle is about 4.4 times the
  pistol's length but kept a similar number of features. Compare features per
  visible region against the sibling props before calling a model done.
  - A rough metric: distinct features per 100 mm of side length, and
    triangles per 100 mm.
  - The K-09 has about 12 features and 11,700 triangles per 100 mm. The K-24
    r02 has about 3 features and 3,600 triangles per 100 mm.
- **Keep edge breaks and small features at physical size.** Chamfers, pins,
  slots and controls follow real part sizes. They do not scale with the object;
  scaling them up makes a large prop look blocky.
  - A first-person rifle is seen from the same distance as a pistol, so its
    chamfers must match the pistol's.
  - The r02 top shoulder was 8.5 × 3.2 mm against the K-09's 2.0 × 1.4. The
    target was 3.0 × 2.8 mm.
- **Fill the mid-size band.** Parts of about 3–15 mm (pins, screws, latches,
  nuts, deflectors, sling hardware) carry the "real object" read. Look for
  feature-free stretches; r02 had about 440 mm of bare top between the sights.
- **Spend triangles on the most-seen surfaces.** In first person that is the
  top and upper housing, the sights, the charging handle and the muzzle. r02 gave
  the smooth lower 37 % of its triangles and the upper only 11 %.
- **Derive curves from the real mechanism.**
  - A curved magazine's sweep follows the taper of stacked cartridges, about
    590 mm radius for 5.56.
  - Real 5.56 "dogleg" magazines run straight below the well, then follow one
    constant-radius arc with a 12–15° forward rake. The front and rear edges
    share one centre, and the floorplate is square to the body's end.
- **Write a researched detail plan per region before the detailed pass.** Cover
  real details (pins, screws, parting lines, rails and slots, sling points,
  markings) plus original details in the family's design language. Give each its
  size, whether it is geometry or material, and its triangle cost. Put most
  additions on sides the concept doesn't show, so the concept-governed view stays
  clean.
- **Nothing too thin.** No pin-like or hairline parts; marking strokes at least
  0.4 mm. Engraved outline graphics read as hairlines in the engine. Use a flush
  inlay in its own material slot instead.
- **Keep repeated detail away from grazing angles.** The K-24 r03 rail (44 slots
  at 10 mm pitch along the whole top) notched the top edge in every raised view.
  Its forward slots fell to about 2 px pitch in first person, which shimmers.
  - Put repeated detail where the camera is close (the rear receiver).
  - Leave far surfaces plain, or give them one continuous feature such as a
    sight channel.
- **Measure detail density by zone, not by whole length.** A plain stock and
  fore-end pull a rifle's whole-length average down. Compare the zones the player
  actually looks at (receiver, grip, controls) with the sibling's equivalents.
  The K-24 r03 averaged 2.6 times sparser than the K-09 over its whole length, but
  its receiver and grip zones were near the K-09's density.
- **Detail what a reload exposes, to one family standard.** The magazine
  drops out on every reload, so its hidden upper body and the empty well are
  first-person surfaces.
  - The magazine needs:
    - real feed lips turned in over the top round. A pistol magazine of the
      G19 class tapers to a single feed, so its second round hides under the
      lips; prove that with a ray count from above, not by eye. The K-09 r13
      brief's lip targets left the round visible.
    - staggered top rounds with rims, extractor grooves and ogives;
    - witness holes backed with brass.
  - Witness counts rise toward the top, because a magazine fills from its base
    (the K-09 reads 6/9/12 bottom to top). A K-09 reviewer once asked for
    the reverse, and the meta-review rejected it.
  - The empty well must not read as a black void. Use:
    - polymer walls past the catch;
    - the catch tip in metal, engaging the magazine's notch at rest. A
      release press may only withdraw it, never drive it toward the
      magazine. Draw the press before modelling it: the K-09 r14 made the
      catch static, and its recorded press then ran the buttons through the
      frame and the catch. Its r15 rocks each button and its catch tooth
      as one lever.
    - the shaft closed by a lit receiver underside with a feed ramp or the
      carrier.

    Light well crops with an extra light from below in both revisions. Also
    render the empty well without that light, in the production finish's
    colours, because a test light can hide a well that still reads black.
  - Reviewers of siblings disagreed: the K-24 r13 accepted a dark shaft, while
    the K-86 r04 and K-09 r13 made it a must-fix. Write one standard into every
    brief instead of letting each reviewer decide.
- **Real dimensions apply to added parts too.** The concept's chunky wedge pad,
  restored at face value, was about twice a real floorplate's height. Real
  extended base pads are 8–14 mm with a 2–3 mm flare.

## Mesh construction and export [mesh-construction.md]

- **SVG path import:** close the `Z` edge as a subdivided segment like every other
  edge. An unsubdivided closing edge gave zero-length tangents that a strict
  importer rejects.
- **Text objects:** strip Blender's font UV map before export. It exports as
  TEXCOORD_0 and produces zero-area UV triangles.
- **Strict game importers (SuperSpec ItemSpec):**
  - Each tangent has an xyz length of at least 1e-12 and w of exactly ±1.
  - Each triangle has a doubled area of at least 1e-12 m².
  - Each primitive has exactly one TEXCOORD set.
  - No UV triangle has zero area or is folded.

  Check all of these in the builder's own `validate-glb.py`.
- **Swells and blends:** custom split normals from the analytic field gradient,
  with smootherstep ramps. Plain vertex normals at lattice edges showed as lumpy
  light patches in the engine.
- **Local fillets over global soft-min:** a soft-min blend shifts every corner of
  the zone. A dedicated fillet on the one corner that creases fixes it alone.
- **Sharp edges next to smooth fields:** put a hard normal split on a chamfer's
  inner edge so the neighbouring swell's shading doesn't bleed across it.
- **Serrations and cutouts:** give the floors and walls a dark recess-shadow
  material slot, so they read at game distance without baked AO.
- **UVs for brush-normal finishes:**
  - Lay U along each part's long axis.
  - Use metric UVs (0.25 m per tile) so finish detail stays physically sized.
  - Place chart seams on molded edges.
  - A rotating blend between two charts more than about 60° apart folds. Split
    the charts at a molded edge instead.
- **Molded junctions need edge loops that follow them.**
  - An even (isotropic) remesh leaves lumps, pinches and wavy silhouettes where
    surfaces meet, such as the guard to grip and the magwell lip to the guard
    root.
  - Adding density doesn't fix it: the K-24 grip top had 37–50 tris/cm² and was
    still lumpy.
- **Flat faces:** triangulate them from their outlines only, and hard-split their
  normals. Interior vertices and smooth shading make flat stock flanks, pads and
  floorplates shade as if bent.
- **Chamfers below the auto-sharp angle shade as a dome.** A 20° shoulder smoothed
  into a flat top reads as a crown. Mark the chamfer edges sharp explicitly.
- **Angled parts need their own UV axis.** A grip raked about 20° off the body
  needs U along its own long axis; r02 had it 61° off. Brush strokes otherwise
  cross the grip diagonally.
- **Delete buried geometry.** Faces inside other parts cost triangles and nothing
  else; r02 had about 2,900, about 10 %.
- **Measure the through-opening, not the edge rounds.** The r02 guard opening was
  claimed at 51.8 × 23 mm but measured 46.7 × 21.2 mm.
- **Real material sets real section thickness.** "Match real guns" shrank the
  guard opening correctly but also thinned the bar to an aluminium-AR 6 mm.
  Molded polymer guards are 10–12 mm, and the thin bar read as a wire loop.
- **No mirrored UV charts across smooth surfaces.** A tangent-handedness flip
  inverts height-derived relief (bumps become dents) along the seam. The K-24 r03
  had 250 mm of flips on the grip root and sights. Gate them at 0 mm.
- **Split long sliver triangles on small steps.** A 0.6 mm step built from
  175 mm slivers got normals 52–100° off their faces and shaded inverted. Keep
  sliver lengths to about 20 mm, and flat-shade small steps.
- **Count facets without quad diagonals.** Section counts on a triangulated mesh
  double if the diagonals are included. A reviewer misreported a 32-facet muzzle
  as 64 that way.
- **A moved transition can collide with another edge.**
  - The K-24 r04 moved the guard's 36→15 mm taper forward to remove an overhang.
    It then crossed the trigger-guard opening's front edge and made a creased
    two-stage bevel. That bevel shaded as a dark diagonal streak.
  - When a fix moves a taper or fillet, check that it still finishes before the
    next feature edge.
- **Scale facet-angle rules to the round's size.** A 20° per-facet rule is right
  for wide blends. On an R2 hand round, 2 facets per quarter deviate about
  0.16 mm from the true arc, under half a pixel in first person. Judge small
  rounds by chord error in pixels, and spend those triangles on visible
  transitions.
- **Merged hardware must stay seated.** Merging screws and nuts into shared
  objects left the K-24 r04 with 79 open edges standing up to 0.91 mm off their
  hosts. Gate open edges at 0.1 mm or less from the host.
- **Blender's exported MikkTSpace tangents may not be byte-stable.** On the
  K-24, tangents varied by about 1e-4 between clean builds, which broke the
  byte-identical gate. Computing tangents in the build script fixed it.
  - Validate them against MikkTSpace: K-24 r04 p95 was 0.7°, with the
    handedness matching on every vertex.
  - Check also orthogonality to the normal, alignment with the U gradient, and
    twist across flat faces.
- **Blender names are limited to 63 bytes.** Longer object names get truncated
  silently. Keep names short so review recipes keep matching them.

## Clean industrial design [evaluation.md, assembly-modeling.md, independent-review.md]

- **Make it read as a CAD-designed product.** The user found some buttons and
  magazine bottoms on the Klali guns "crooked". Fidelity and topology reviews had
  passed them.
- **Sit every part on a datum.**
  - Datums: the bore axis, the housing top, the parting plane, the centre plane,
    the grip axis.
  - Faces square to their actuation or fastening axis.
  - Concentric round features.
  - Fasteners in rows aligned to an edge.
  - Exact pitches.
  - Mirrored ambidextrous parts.
  - No small rotations without a reason (mechanism, ergonomics or concept),
    recorded per part.
- **Add a mechanism and industrial-design critic.**
  - It drafts a plausible internal mechanism to scale (side and top sections,
    plus the fire-control group and the magazine) before seeing the model.
  - It then checks that external features land on the mechanism: pins on the
    fire-control pin axes, the selector on its shaft, the port at the bolt face,
    and the charging slot against bolt travel.
  - It lists every part's rotation against its datum as justified or arbitrary,
    and writes a datum plan the builder can apply.
  - Drawing the mechanism pushes the exterior towards clean, CAD-like layout.
- **Near-parallel reads as crooked.** Edges a few degrees apart look like a
  mistake. Make lines exactly parallel, or clearly different (about 5° or more)
  for a stated reason.
  - The K-24 base pad was a 2.3° wedge: top 13.2°, bottom 10.9°.
  - The K-09 baseplate had three near-parallel lines from the concept (12.1°,
    13.2° and 13.9°) and a 1.9° wedge.
  - The K-09 hex bolt release was an irregular hexagon whose opposite sides
    were 2.6–6.6° off parallel.
  - Concept drawings are hand-drawn, so tracing them copies these small
    errors. Snap traced outlines to datums and exact parallels.
- **End lips and flares on a land, never a run-out.** A lip whose face meets the
  next surface at a grazing angle ends in a knife edge, and it shades soft and
  lumpy. The K-09 heel-cap lips ended at 0.03–0.5 mm. Give each one a flat top on
  the datum, at least 1 mm deep, with a clean step.
- **Give seats a uniform margin.** A button on a spot face reads as fitted when
  the land is even all round. The K-09 pill had 0.1 mm of land at its ends and
  3.75 mm at its sides; an obround land with a uniform 0.75 mm margin fixes that.
- **Judge each face separately.** The mechanism critic first passed the K-24
  base pad as "justified", because its top was square to the curved body. Only
  when measured face by face did the bottom (10.9°, on no datum) and the skewed
  lip show up. Floorplates should be constant thickness, square to the body (as
  on STANAG and PMAG magazines).
- **Draw schematics from several directions.** The user asked for this explicitly,
  for every schematic and in the skills. Ported to `schematic-workflow.md` on
  2026-11-28.
  - Views: side, top/plan, front/end, and underside or rear where parts live there.
  - Sections through each key interface, with the cutting planes marked.
  - A side view alone hid the K-86 sniper's square spine nose and box brake. The
    user found both blocky.
- **Check that the prop is usable.** The user asked for this as a review criterion. The mechanism critic also covers usability, after researching how real counterparts load, feed and aim. It checks:
  - **Loading:** the magazine's insertion path, latch, and feed exit over the bolt.
  - **Aiming:** the eye at a natural cheek weld sees through the sight along a line parallel to the bore, with nothing in the way. Confirm with a first-person sight-picture render.
  - **Reach:** the firing hand reaches the trigger, and the support hand finds its position.
  - **Controls:** every control can be reached without breaking the grip.
  - **Moving parts:** none strikes either hand at full travel.
  - **Ejection:** cases clear the hand and the face.
- **Taper or bevel the ends of long parts.** A square block at the end of a long,
  slender silhouette looks wrong at that scale, even when the concept draws it.
  The K-86 spine nose and muzzle brake are examples. Rake the face, chamfer it in
  plan and elevation, or round the section, scaled to the part.

## Process [SKILL.md, independent-review.md, model-revision-review.md]

- **Detail first, LoD later.** Build the most detailed version (LOD0) without a
  triangle ceiling, then derive the LoD levels as a separate step.
  - The K-24 r03–r05 ceilings cut or skipped legible details.
  - Mesh hygiene still applies at LOD0, because it isn't LoD: delete buried
    geometry, triangulate flats from their outlines, add no density that does
    nothing for shading.
  - Tag optional details in the ledger as LoD drop candidates, with their cost.
  - ItemSpec declares LoD levels as distance-switched alternatives.
  - Audit the hygiene rules explicitly; neither K-24 r06 nor r07 ledger
    reported on hygiene. Re-triangulate flat faces from their outlines only
    where the shading normals are flat too, so that field-gradient swells keep
    their shading.
  - Verify hygiene estimates with a real re-triangulation. The K-24 r07
    topology critic first estimated 11,081 removable triangles (28 %), then
    withdrew it.
    - Its probe had also dissolved in-line vertices along seams and hard edges
      that the neighbouring surface needed, which would open T-junctions.
    - The true flat-face excess was about 1.3k triangles. About 850 of those
      sat on smooth-shaded field faces, which the 0.5° rendered-normal limit
      correctly protected.
    - r08 removed 466 triangles, with at most 0.07° of normal change. A face
      whose UVs aren't linear across it can't be re-triangulated without moving
      the texture.
  - Derive the LoD levels from a sampled-error probe at the device's pixel
    size. On the iPhone 17 Pro that is about 0.71 mm per pixel per metre. For
    the K-24, the probe gave:
    - LOD1 from about 1.5 m: about 12k triangles, at 0.5 mm p99 error;
    - LOD2 from about 6 m: about 4k triangles, at 2 mm p99 error;
    - beyond about 25 m: cull, or a small hull.
  - Markings and sub-millimetre reliefs are the first LOD1 drops.

- **Deterministic builds:**
  - Use a self-contained build script (stdlib, bpy, bmesh, mathutils only).
  - Require two clean builds to produce a byte-identical GLB.
  - Freeze each revision with a `frozen-source/` copy of every script and output.
- **Revision review:**
  - Cover every important part with at least one fixed section. The K-24 r02 had
    no fixed section on the pistol grip, because every cut crossed an intended
    change.
  - Add the missing fixed sections by baselining the current revision for the
    next one.
- **Test in the target engine early:**
  - Import a work-in-progress into the real engine, not just Blender renders.
  - The engine shows importer failures (tangents, UVs) and appearance problems
    Blender hides (hairline engraving, lumpy shading, scale of detail).
- **Keep critics independent:**
  - Don't pass the user's or coordinator's suspicions to critics. Reconcile
    afterwards; agreement is then real corroboration.
  - Keep builder ledgers and construction plans from critics until they have
    recorded their findings.
  - Builders' self-reported passes are not evidence. The K-24 r02 critics found
    several ledger claims false, and an IoU that excluded the guard region hid a
    guard defect.
  - Give the next builder the critics' measurement scripts to rerun, and require
    before/after numbers.
  - Require full diagnostic lists. The K-24 r03 builder's thickness list left out
    a 0.0 mm fold and a 0.36 mm edge from the same run.
  - Run critics in stages. Each records its findings from the sources and the
    frozen model first. Only then does it read the previous review (to grade
    each finding resolved, partly or regressed) and the builder's ledger (to
    audit claims).
- **Prevent revision churn.**
  - Before each brief, check every new ask against earlier asks and decisions
    for that part, and flag reversals.
  - Require each reviewer-proposed fix to show its checks against neighbouring
    parts.
  - Ask the user whether to stop or continue every 4 revisions.
  - The K-24 and K-09 churned without this:
    - the K-24 base pad went wedge → thinner wedge → constant plate;
    - the K-24 magazine-release boss was added, removed, then re-added as a
      land;
    - one K-09 button seat took four passes, because the spot face, the guard
      chamfer and the button length were never checked together;
    - a datum plan's selector stations collided with the hex it also moved.
- **Meta-review findings before each brief.** The user asked for this: when a
  reviewer flip-flops between feedbacks, the feedback is invalid. Ported to
  `independent-review.md` ("Meta-review of findings") on 2026-11-28.
  - A separate meta-reviewer reads every earlier review, ledger, conflict table
    and user decision. It classifies each new finding as one of:
    - valid;
    - flip-flop: undoes or re-does an earlier ask or an accepted state, A → B → A,
      or a target moved without new evidence;
    - contradiction between concurrent reviewers;
    - not evidenced.
  - Flip-flop and not-evidenced findings are dropped. A flip-flop survives only
    with new evidence the earlier call missed, or with a user request. It then
    goes to the coordinator or the user as an explicit conflict.
  - The coordinator settles contradictions before writing the brief. Record the
    classification, and tell the reviewer why a finding was set aside.
  - If one reviewer role keeps flip-flopping on an asset, replace it with a fresh
    reviewer briefed on the history.
- **Narrow the loop as revisions converge.** The K-24 took five revisions:
  - r02 and r03 got fresh critics;
  - r04 and r05 resumed the same critics for verification passes, with their
    own scripts and positions;
  - r05 was a targeted repair, with everything else held fixed against
    windowed sections.

  Resuming saves rebuilding the measurement setup. Ask resumed critics for a
  fresh look at changed regions too, so a fix's side effects get caught. The r04
  guard taper crossing the opening's front edge was caught that way.
- **Keep review output inside the project.** Give critics and builders explicit
  output folders. A stray render to `C:\renders` left a folder that the agent's
  safety rules wouldn't let it delete.
- **Triangle budget references:** K-09 pistol 21.6k triangles, Chatter pistol
  22.8k, K-24 rifle r02 29.6k, r03 36.7k (ceiling 38k). Target iPhone at 100 fps.
  Fine surface texture (stipple, dots, brush grain) belongs in the procedural
  material, not geometry.
- **Budget primitives, not just triangles.** Each exported object and material pair
  is a primitive, so a draw call. SuperSpec ItemSpec also bakes a colour map and a
  normal map for each one.
  - Splitting hardware into many small objects multiplies this cost. The K-24 r03
    went from 34 to 58 meshes for 24 % more triangles. Its textures went from 103
    to 175, and the export from 17.5 to 25.6 MB.
  - The K-09 has 28 meshes. Merge small parts that share a slot unless they need
    to stay separate.
- **Whole-part revision sections fail by design when a part changes.** Use
  windowed fixed sections that avoid the intended changes, and record each
  window's bounds in the recipe so the next revision reuses it.
- **Settle conflicts between real geometry and the concept outline in the brief.**
  A base pad square to a raked magazine body can't also follow the concept's
  opposite bottom tilt. Say which one governs before the builder starts.
- **Builder pass claims must be reproducible.** Builders twice reported gates as
  passing when a verifier could not reproduce them:
  - a smoothing check that only compared shared vertex indices;
  - a plan-corner gate measured at the land only;
  - a glyph "counter" measured as the mouth, not the inscribed circle;
  - a magazine see-through check rendered against a dark background.

  Ask for the exact script and numbers for every gate. Weld by position before
  testing edges, and check see-through against white.
- **Model moving parts so the animation shows real things.** A magazine modelled
  only as its visible stub, or a magazine with no top, reads as an empty box when
  drawn out in first person. Model the hidden body, lips, a top round and the
  follower, and keep them hidden at rest. Moving parts need closed shells in every
  pose, not just at rest.
- **Usability numbers need a source.** One trigger-travel target ("12.5 mm") had
  no source, and a measured stock trigger travels 8.6–9.7 mm. Another, a 6 mm
  finger clearance, came from an earlier revision's value. Cite where each
  usability target comes from before a builder chases it.
- **Glass needs its own finish.** Binding a MaterialSpec finish replaces the
  source GLB's opacity. A glass slot needs a recipe with an `opacity` output below
  1, and its panes must face the eye.
- **Deterministic builds may need one thread.** Blender's threaded MikkTSpace can
  flip a tangent's last bit. Build with `--threads 1`, and have the script warn
  when it is missing.

## Windows tooling [README.md]

- **PowerShell 5.1:**
  - `Set-Content -Encoding utf8` writes a byte-order mark, which breaks JSON
    parsers. Use `[IO.File]::WriteAllText` or a POSIX shell for JSON edits.
  - With `$ErrorActionPreference = 'Stop'`, native tools' stderr (cargo, blender)
    counts as an error. Use `'Continue'` and check `$LASTEXITCODE` instead.
- **Blender:**
  `& 'C:\Program Files\Blender Foundation\Blender 4.5\blender.exe' --background --factory-startup --python <script> -- <args>`.
