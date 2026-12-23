//! Reuse the fitted soil as the ground for TreeSpec lawns.
use super::*;
use superspec_geometry::{clipping::inset_profile, triangulate};

impl Floor<'_> {
    pub(super) fn plant_noise(&self, edge: usize, station: usize, channel: u32) -> f64 {
        let parcel = self.source.id.bytes().fold(self.seed, |key, b| {
            (key ^ u32::from(b)).wrapping_mul(16_777_619)
        });
        let mut key = parcel
            ^ (edge as u32).wrapping_mul(0x9e37_79b9)
            ^ (station as u32).wrapping_mul(0x85eb_ca6b)
            ^ channel.wrapping_mul(0xc2b2_ae35);
        key = (key ^ (key >> 16)).wrapping_mul(0x7feb_352d);
        key = (key ^ (key >> 15)).wrapping_mul(0x846c_a68b);
        f64::from(key ^ (key >> 16)) / f64::from(u32::MAX)
    }

    pub(super) fn plant_bed(
        &mut self,
        name: &str,
        soils: &[Plot],
        frame: Front,
        base: f64,
    ) -> Result<(), Diagnostic> {
        let surface = base + 0.004;
        for (i, soil) in soils.iter().enumerate() {
            self.piece(
                &format!("{name}/soil-{i}"),
                soil,
                surface,
                0.004,
                "garden-soil",
                false,
            );
            if self.planting.lawn {
                self.lawn(&format!("{name}/lawn-{i}"), soil, frame, surface)?;
            }
        }
        Ok(())
    }

    fn lawn(&mut self, name: &str, soil: &Plot, f: Front, surface: f64) -> Result<(), Diagnostic> {
        let across = normal(f.axis);
        // Keep roots and the short lateral spread of the grass clear of the lip.
        for (i, turf) in inset_profile(soil, 0.065).into_iter().enumerate() {
            let local: Plot = turf
                .into_iter()
                .map(|ring| {
                    ring.into_iter()
                        .map(|p| {
                            let delta = sub(p, f.start);
                            [dot(delta, f.axis), dot(delta, across), 0.]
                        })
                        .collect()
                })
                .collect();
            let (low, high) = local[0].iter().fold(
                ([f64::INFINITY; 2], [f64::NEG_INFINITY; 2]),
                |(low, high), p| {
                    (
                        std::array::from_fn(|k| low[k].min(p[k])),
                        std::array::from_fn(|k| high[k].max(p[k])),
                    )
                },
            );
            // Work in the wall frame. Modest patches bound TreeSpec's candidate
            // grid even when the bed wraps a large court or includes a hole.
            let size = [12., 6.];
            let count: [usize; 2] =
                std::array::from_fn(|k| ((high[k] - low[k]) / size[k]).ceil() as usize);
            if count[0].saturating_mul(count[1]) > crate::resolve::MAX_EXPANDED_ELEMENTS {
                return Err(self.source.fail(
                    "AML_COMPLEXITY",
                    "The planted bed exceeds the plaza lawn patch budget.",
                ));
            }
            for x in 0..count[0] {
                for y in 0..count[1] {
                    let [a, b] = [low[0] + x as f64 * size[0], low[1] + y as f64 * size[1]];
                    let [c, d] = [a + size[0], b + size[1]];
                    let window = [[a, b, 0.], [c, b, 0.], [c, d, 0.], [a, d, 0.]];
                    for (j, part) in intersect_profile(&local, &window).into_iter().enumerate() {
                        if surface_area(&part) < 0.16 {
                            continue;
                        }
                        let rings = part
                            .into_iter()
                            .map(|ring| ring.into_iter().map(|p| sub(p, [a, b, 0.])).collect())
                            .collect();
                        let Ok(mesh) = triangulate(rings, &[], &[]) else {
                            continue;
                        };
                        let mut origin = f.at(a, b);
                        origin[2] = surface;
                        self.children.push(generated(
                            self.source,
                            "foliage",
                            format!("{}/{}-{i}-{x}-{y}-{j}", self.source.id, name),
                            [
                                ("src", text("lawn-grass")),
                                ("position", vector(origin)),
                                ("rotation", vector([0., 0., f.angle()])),
                                ("points", Value::Points(mesh.points)),
                                ("triangles", Value::Triangles(mesh.triangles)),
                            ],
                        ));
                    }
                }
            }
        }
        Ok(())
    }
}
