# Industrial power materials

The courtyard power items use the procedural `molded-rubber.material.ts` finish.
Its inputs are intrinsic to the surface, and the tint, roughness and relief can
be set separately for seals and strain relief.

The legacy bench publisher reads `molded-rubber-grain.png`,
`molded-rubber-normal.png` and `molded-rubber-roughness.png`. These are the
existing publisher's filtered rubber detail fields, retained at 504 by 504
pixels as self-contained legacy companions. The old derivation sampled the
stool region of the market hero atlas. The published material now reads the
companion bytes directly.
