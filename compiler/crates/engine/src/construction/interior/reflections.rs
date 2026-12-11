//! Local capture boxes fitted to the connected orthogonal interior.
use super::{InteriorOutput, room_error, topology::Point};
use std::collections::BTreeMap;
use superspec_aml::architecture::Node;
use superspec_types::{
    diagnostic::Diagnostic,
    lighting::{Bounds, Volume, VolumeKind},
};

type Rect = [Point; 2];

/// Sweep the contour once per X strip and join equal spans. The resulting
/// boxes stay inside a concave room without spending captures on AML seams.
fn rectangles(outline: &[Point]) -> Vec<Rect> {
    let mut columns: Vec<_> = outline.iter().map(|p| p[0]).collect();
    columns.sort_unstable();
    columns.dedup();
    let mut boxes = Vec::new();
    let mut open: BTreeMap<[i32; 2], Rect> = BTreeMap::new();
    for column in columns.windows(2) {
        let [west, east] = [column[0], column[1]];
        let mut crossings: Vec<_> = outline
            .iter()
            .zip(outline.iter().cycle().skip(1))
            .filter_map(|(&a, &b)| {
                (a[1] == b[1] && a[0].min(b[0]) <= west && east <= a[0].max(b[0])).then_some(a[1])
            })
            .collect();
        crossings.sort_unstable();
        let mut next = BTreeMap::new();
        for pair in crossings.chunks_exact(2) {
            let span = [pair[0], pair[1]];
            let mut rect = open
                .remove(&span)
                .unwrap_or([[west, span[0]], [east, span[1]]]);
            rect[1][0] = east;
            next.insert(span, rect);
        }
        boxes.extend(open.into_values());
        open = next;
    }
    boxes.extend(open.into_values());
    boxes.sort_unstable();
    boxes
}

pub(super) fn fit(
    output: &mut InteriorOutput,
    source: &Node,
    outline: &[Point],
    floor: f64,
    ceiling: f64,
    frontage: super::super::framed_shell::ReflectionFrontage,
    priority: i32,
) -> Result<(), Diagnostic> {
    use super::super::procedural::text;
    use super::topology::{lattice, metres};

    let street = lattice([0., frontage.room_y])[1];
    let aperture = lattice(frontage.aperture);
    for (index, rect) in rectangles(outline).into_iter().enumerate() {
        let [min, max] = rect.map(metres);
        let reaches_storefront =
            rect[0][1] == street && rect[0][0] < aperture[1] && rect[1][0] > aperture[0];
        let capture = [
            (min[0] + max[0]) / 2.,
            (min[1] + max[1]) / 2.,
            floor + (0.64 * (ceiling - floor)).min(1.65),
        ];
        let volume = Volume {
            id: String::new(),
            kind: VolumeKind::Reflection,
            bounds: Bounds {
                min: [
                    min[0],
                    if reaches_storefront {
                        frontage.glazing_y.min(min[1])
                    } else {
                        min[1]
                    },
                    if reaches_storefront {
                        frontage.sill.min(floor)
                    } else {
                        floor
                    },
                ],
                max: [
                    max[0],
                    max[1],
                    if reaches_storefront {
                        frontage.head.max(ceiling)
                    } else {
                        ceiling
                    },
                ],
            },
            capture: Some(capture),
            // The assembler pads receivers in world metres, after placement.
            blend: 0.25,
            priority,
            spacing: None,
            resolution: None,
            texels_per_meter: None,
        };
        let record = serde_json::to_string(&volume)
            .map_err(|error| room_error(source, error.to_string()))?;
        output.add(
            source,
            "group",
            &format!("reflection-{index}"),
            [("building-reflection", text(&record))],
        );
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn join_seams_disappear_and_concave_returns_do_not_receive_a_capture_box() {
        assert_eq!(
            rectangles(&[[0, 0], [2, 0], [4, 0], [4, 4], [2, 4], [0, 4]]),
            [[[0, 0], [4, 4]]],
        );
        assert_eq!(
            rectangles(&[[0, 0], [8, 0], [8, 3], [5, 3], [5, 6], [0, 6]]),
            [[[0, 0], [5, 6]], [[5, 0], [8, 3]]],
        );
    }
}
