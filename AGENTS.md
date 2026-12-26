# LevelSpec repository guidance

## Skills

- For optional prop art and procedural-versus-AI asset comparisons, apply [level-prop-assets](.agents/skills/level-prop-assets/SKILL.md). This does not require AI generation for ordinary map authoring.
- For TypeScript creation/refactoring/review, apply [write-readable-typescript](.agents/skills/write-readable-typescript/SKILL.md).
- For test design, review or consolidation, apply [maintain-tests](.agents/skills/maintain-tests/SKILL.md).
- For map layout, topology and circulation authoring/review, apply [level-authoring](.agents/skills/level-authoring/SKILL.md).
- For FPS map creation or gameplay-relevant geometry revisions, including cover repairs, follow [fps-map-workflow](.agents/skills/fps-map-workflow/SKILL.md), the authority for phases and review progression. Keep local repairs local.
- For FPS territory, objectives, information and rotations, apply [fps-strategy-design](.agents/skills/fps-strategy-design/SKILL.md); for corridors, cover, obstacles, vantage points and sightlines, apply [fps-combat-geometry](.agents/skills/fps-combat-geometry/SKILL.md).
- For FPS gameplay critique, population scenarios or playtest analysis, apply [fps-map-review](.agents/skills/fps-map-review/SKILL.md). Architectural-only and presentation-only work does not require FPS review.
- For real-image study informing themed invention or for source-constrained maps, apply [reference-level-authoring](.agents/skills/reference-level-authoring/SKILL.md), selecting inspiration or fidelity as appropriate.
- For illustrated preview rendering/review, apply [level-preview-art](.agents/skills/level-preview-art/SKILL.md).
- For architectural plausibility, enclosure, roofs/ceilings and environmental completeness, apply [level-architecture-review](.agents/skills/level-architecture-review/SKILL.md), distinct from renderer styling and gameplay review.

## Current contracts

LevelSpec owns AML, its schema and checkers, city catalogs, level construction and the web editor under `compiler/`. Read [the quickstart](README.md) and [AML](compiler/docs/AML.md). The implementation uses the installed SuperSpec native and Studio SDKs. A level exports as an editable SuperSpec project or an .sspack containing native materials, meshes and game objects. Keep AML and city-specific rules in LevelSpec.

Use meters and right-handed Z-up in domain code; exporters own axis conversion.
Keep render visibility, collision and navigation separate. Navigation sampling is
not continuous proof; static premap success does not verify gameplay reachability.

Emit errors for definite invalid input or demonstrated violations of declared
requirements. Emit non-blocking warnings for geometry that may be wrong but could
be intentional; missing architectural intent is not a reason to omit a warning.
Make findings immediately inspectable with source objects/locations, spatial
bounds and an inspection target, plus the evidence and reason for concern.
Distinguish an inconclusive sampled check from a demonstrated failure. Warnings
request review; they do not authorize automatic geometry changes.

## Existing commands

Use `npm run levelspec -- init|validate|preview|export ...` from the repository root. Keep Node 24, the pinned Rust toolchain and an external Cargo target directory. Build Wasm with `./tools/rust.ps1 wasm`. Run `npm run dev:rust` for live AML editing. `npm run test:assets` exercises the editable pack handoff. The compiler's feature suites live in `compiler/tests/suites.mjs`.

Keep authored maps, local assets, project evidence and source-linked behavior tests. Preserve intentional local work and archives. Use [the map delivery workflow](compiler/docs/WORLDSPEC-WORKFLOW.md) for affected game tiers. Check changes from the browser and native CLI independently. Review engine distribution changes before updating source pins.
