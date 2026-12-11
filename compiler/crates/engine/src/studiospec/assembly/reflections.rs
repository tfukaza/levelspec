//! Turn a building's fitted reflection boxes into the scene lighting record.
use superspec_geometry::Matrix;
use superspec_types::{
    architecture::Node,
    diagnostic::Diagnostic,
    hash::fnv1a64,
    lighting::{Bounds, Lighting, MAX_COORDINATE, MAX_VOLUMES, Volume, VolumeKind},
};

// The published reflection field uses eight entries in both render adapters.
const RUNTIME_LIMIT: usize = 8;
const RECEIVER_MARGIN: f64 = 0.32;

struct PlacedVolume {
    volume: Volume,
    core: Bounds,
}

pub(super) struct ReflectionVolumes(Vec<PlacedVolume>);

impl ReflectionVolumes {
    pub(super) fn new() -> Self {
        Self(Vec::new())
    }

    pub(super) fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    pub(super) fn place(
        &mut self,
        record: &str,
        id: &str,
        frame: Matrix,
        source: &Node,
    ) -> Result<(), Diagnostic> {
        let mut volume: Volume = serde_json::from_str(record)
            .map_err(|error| source.fail("AML_LIGHTING", error.to_string()))?;
        let [min, max] = frame.bounds([volume.bounds.min, volume.bounds.max]);
        let capture = center(&volume);
        volume.capture = Some(frame.point(capture));
        // Pad after placement so scaled rooms still give floors and panes
        // their full blend weight on the receiver plane.
        let margin = RECEIVER_MARGIN.max(volume.blend + 0.05);
        volume.bounds = Bounds {
            min: min.map(|value| (value - margin).max(-MAX_COORDINATE)),
            max: max.map(|value| (value + margin).min(MAX_COORDINATE)),
        };
        if !valid_capture(&volume) {
            return Ok(());
        }
        volume.id = format!("room-reflection-{:016x}", fnv1a64(id.as_bytes()));
        self.0.push(PlacedVolume {
            volume,
            core: Bounds { min, max },
        });
        Ok(())
    }

    pub(super) fn install(
        mut self,
        lighting: &mut Lighting,
        receivers: Option<[[f64; 3]; 2]>,
        scene: Option<[[f64; 3]; 2]>,
    ) {
        let authored: Vec<_> = lighting
            .volumes
            .iter()
            .filter(|volume| volume.kind == VolumeKind::Reflection)
            .collect();
        let room = RUNTIME_LIMIT
            .saturating_sub(authored.len())
            .min(MAX_VOLUMES.saturating_sub(lighting.volumes.len()));
        if room == 0 {
            return;
        }
        let area =
            |bounds: Bounds| (bounds.max[0] - bounds.min[0]) * (bounds.max[1] - bounds.min[1]);
        self.0.sort_by(|a, b| {
            b.volume
                .priority
                .cmp(&a.volume.priority)
                .then_with(|| area(b.core).total_cmp(&area(a.core)))
                .then(a.volume.id.cmp(&b.volume.id))
        });
        let needs_background = authored.is_empty()
            && receivers.is_some_and(|bounds| {
                self.0.len() > room
                    || corners(bounds).any(|point| {
                        !self
                            .0
                            .iter()
                            .any(|item| contains(item.volume.bounds, point))
                    })
            });
        let background = (needs_background && room > 1)
            .then(|| background(scene?, receivers?))
            .flatten()
            .filter(|probe| !lighting.volumes.iter().any(|volume| volume.id == probe.id));
        let available = room - usize::from(background.is_some());
        let selected: Vec<_> = background
            .into_iter()
            .chain(
                self.0
                    .into_iter()
                    .filter(|item| {
                        !lighting
                            .volumes
                            .iter()
                            .any(|volume| volume.id == item.volume.id)
                            && !authored.iter().any(|volume| {
                                contains(volume.bounds, item.core.min)
                                    && contains(volume.bounds, item.core.max)
                            })
                    })
                    .take(available)
                    .map(|item| item.volume),
            )
            .collect();
        // The reflection shaders select the last fully covering capture. Keep
        // authored captures after fitted ones even when only their edges overlap.
        let first_authored = lighting
            .volumes
            .iter()
            .position(|volume| volume.kind == VolumeKind::Reflection)
            .unwrap_or(lighting.volumes.len());
        lighting
            .volumes
            .splice(first_authored..first_authored, selected);
    }
}

fn corners(bounds: [[f64; 3]; 2]) -> impl Iterator<Item = [f64; 3]> {
    (0..8).map(move |index| std::array::from_fn(|axis| bounds[(index >> axis) & 1][axis]))
}

fn background(scene: [[f64; 3]; 2], receivers: [[f64; 3]; 2]) -> Option<Volume> {
    let capture = std::array::from_fn(|axis| (scene[0][axis] + scene[1][axis]) * 0.5);
    let volume = Volume {
        id: "room-reflection-background".into(),
        kind: VolumeKind::Reflection,
        bounds: Bounds {
            min: std::array::from_fn(|axis| {
                scene[0][axis]
                    .min(receivers[0][axis] - 0.5)
                    .max(-MAX_COORDINATE)
            }),
            max: std::array::from_fn(|axis| {
                scene[1][axis]
                    .max(receivers[1][axis] + 0.5)
                    .min(MAX_COORDINATE)
            }),
        },
        capture: Some(capture),
        blend: 0.5,
        priority: 0,
        spacing: None,
        resolution: None,
        texels_per_meter: None,
    };
    valid_capture(&volume).then_some(volume)
}

fn valid_capture(volume: &Volume) -> bool {
    let capture = center(volume);
    (0..3).all(|axis| {
        volume.bounds.min[axis] < capture[axis] && capture[axis] < volume.bounds.max[axis]
    })
}

fn center(volume: &Volume) -> [f64; 3] {
    volume.capture.unwrap_or_else(|| {
        std::array::from_fn(|axis| (volume.bounds.min[axis] + volume.bounds.max[axis]) * 0.5)
    })
}

fn contains(bounds: Bounds, point: [f64; 3]) -> bool {
    (0..3).all(|axis| (bounds.min[axis]..=bounds.max[axis]).contains(&point[axis]))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn volume(id: String, x: f64) -> Volume {
        Volume {
            id,
            kind: VolumeKind::Reflection,
            bounds: Bounds {
                min: [x, 0., 0.],
                max: [x + 2., 2., 3.],
            },
            capture: Some([x + 1., 1., 1.5]),
            blend: 0.25,
            priority: 0,
            spacing: None,
            resolution: None,
            texels_per_meter: None,
        }
    }

    #[test]
    fn authored_room_overrides_and_scene_limit_preserve_a_usable_field() {
        let mut lighting = Lighting::default();
        lighting.volumes = (0..7)
            .map(|i| volume(format!("authored-{i}"), i as f64 * 10.))
            .collect();
        let candidate = |id, x| {
            let volume = volume(id, x);
            PlacedVolume {
                core: volume.bounds,
                volume,
            }
        };
        ReflectionVolumes(vec![
            candidate("duplicate".into(), 0.),
            candidate("new-room".into(), 70.),
            candidate("other-room".into(), 80.),
        ])
        .install(&mut lighting, None, None);
        assert_eq!(lighting.volumes.len(), 8);
        assert_eq!(lighting.volumes.first().unwrap().id, "new-room");
        assert_eq!(lighting.volumes.last().unwrap().id, "authored-6");
    }

    #[test]
    fn prioritized_room_survives_larger_generated_captures_when_space_is_limited() {
        let mut lighting = Lighting::default();
        lighting.volumes = (0..7)
            .map(|i| volume(format!("authored-{i}"), f64::from(i) * 10.))
            .collect();
        let mut lobby = volume("large-lobby".into(), 70.);
        lobby.bounds.max[0] = 79.;
        let mut meeting = volume("meeting-room".into(), 80.);
        meeting.priority = 1;
        ReflectionVolumes(
            [lobby, meeting]
                .into_iter()
                .map(|volume| PlacedVolume {
                    core: volume.bounds,
                    volume,
                })
                .collect(),
        )
        .install(&mut lighting, None, None);
        assert_eq!(lighting.volumes.len(), 8);
        assert_eq!(lighting.volumes[0].id, "meeting-room");
    }

    #[test]
    fn local_accent_keeps_room_coverage_and_exterior_keeps_its_fallback() {
        let candidate = || {
            let volume = volume("fitted".into(), 0.);
            ReflectionVolumes(vec![PlacedVolume {
                core: volume.bounds,
                volume,
            }])
        };
        let mut lighting = Lighting::default();
        let mut accent = volume("accent".into(), 0.);
        accent.bounds = Bounds {
            min: [0.75, 0.75, 1.25],
            max: [1.25, 1.25, 1.75],
        };
        lighting.volumes.push(accent);
        let receivers = Some([[-1., 0., 0.], [2., 2., 3.]]);
        candidate().install(&mut lighting, receivers, receivers);
        assert_eq!(
            lighting
                .volumes
                .iter()
                .map(|v| v.id.as_str())
                .collect::<Vec<_>>(),
            ["fitted", "accent"]
        );
        lighting.volumes.clear();
        candidate().install(&mut lighting, receivers, receivers);
        assert_eq!(
            lighting
                .volumes
                .iter()
                .map(|v| v.id.as_str())
                .collect::<Vec<_>>(),
            ["room-reflection-background", "fitted"]
        );
    }
}
