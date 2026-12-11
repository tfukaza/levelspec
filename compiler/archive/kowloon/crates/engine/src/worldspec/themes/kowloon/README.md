# Legacy Kowloon theme

The separate [Kowloon Archive distribution](../../../../../../README.md#kowloon-archive)
includes this WorldSpec adapter, legacy AML vocabulary, and the `@kowloon`
catalog. Explicit `theme="kowloon"` and historical files without a theme selector
use the same adapter in that distribution. This directory remains the source
owner of the archived implementation and assets.

- `assets/` holds archived ItemSpec definitions, materials, lighting, and
  companions. `items/` holds their native generators.
- `authoring/` holds the offline producers needed to reproduce their packs.
- The [LevelSpec demo archive](../../../../../../../levelspec/demos/archive/README.md)
  holds the Kowloon Bench and Kowloon Courtyard. Both scenes ship with the
  compatibility package.
- LevelSpec owns the Kowloon building, circulation, storefront, balcony,
  signage and Dragon Ford studies, the previous courtyard, and the
  `klali-stoa` project. Their source and game publishers retain the legacy
  bindings and distribution pins.

Current Industrial plugs reuse the shared Standard metal recipes and the
Industrial library's molded rubber. That library also owns the exact
encoded rubber companions used by the earlier Industrial Bench publisher.
