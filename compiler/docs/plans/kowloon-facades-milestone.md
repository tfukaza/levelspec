# Kowloon façades milestone

The shipped Kowloon WorldSpec theme uses its shared ItemSpec kit for the
`shophouse`, `verandah`, and `postwar` façade layouts. Unnamed façades keep
their seeded building families. An authored `facade-kit="legacy"` selects the
earlier construction for a named layout. See the [AML building reference](../AML.md#building-footprints).

The kit reuses window, wall, and street-level parts across the three layouts.
It supports rounded wraparound verandahs, projecting first upper floors,
staggered enclosed bays, and upper-floor stacks wider than the shop level.
Medium adds signs, paper notices, concrete brackets, and clipped rainwater
pipes. Its bake uses the Kowloon layered plaster, dusty window glass, and
balcony concrete with local runoff and edge response. The concrete and
plaster recipes use softer fractal pigment transitions and quieter hue and
value variation. Low and Very Low use the shared stock finishes and omit the
Medium dressing.

The LevelSpec acceptance scene is
`projects/kowloon-buildings/dressed-facade-study.aml`. Its five buildings
exercise the named façade defaults and retain explicit seeds for visual
comparison. The earlier studies retain explicit kit selections.

The study buildings are render-only. The full WorldSpec export smoke uses
the same street with an authored collision floor, so the publisher exercises
both the visual export and the separate collision export.
