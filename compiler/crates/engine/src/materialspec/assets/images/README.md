# Standard image catalog

This directory is the shipped image catalog used by native and browser
compilation. Material programs, image materials and AML use library keys
of the form `@standard/images/<name>`. The compiled catalog uses
`superspec-material:<name>` as its image identity.
[Provenance](provenance.json) records the original LevelSpec project paths.
Historical theme-specific assets and mesh catalogs are in the
[Kowloon archive](../../../../../../archive/kowloon/README.md).

The native CLI and offline material tool resolve shipped images from a
`libraries/standard/images/` directory beside their executable, falling back to this checkout's
`crates/engine/src/materialspec/assets/images/` during development. Browser builds bundle the same files.
Offline recipes can read authored source art from a LevelSpec checkout. Set
`SUPERSPEC_ROOT` to select the SuperSpec checkout used by the native tools.
