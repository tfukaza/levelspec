//! Deterministic plan adjacency in the AML millimetre lattice.
use super::room_error;
use std::{collections::BTreeMap, ops::Range};
use superspec_aml::architecture::{Node, Value};
use superspec_geometry::{clipping, math::area, triangulate};
use superspec_types::diagnostic::Diagnostic;

pub(super) type Point = [i32; 2];

pub(super) fn lattice(point: [f64; 2]) -> Point {
    point.map(|value| (value * 1000.).round() as i32)
}

pub(super) fn metres(point: Point) -> [f64; 2] {
    point.map(|value| f64::from(value) / 1000.)
}

pub(super) struct Room<'a> {
    pub source: &'a Node,
    pub outline: Vec<Point>,
    pub ceiling: f64,
    pub commons: bool,
}

pub(super) struct Run {
    pub axis: usize,
    pub line: i32,
    pub span: Range<i32>,
    /// Positive transverse side first (left when looking along +X, right along +Y).
    pub sides: [Option<usize>; 2],
}

impl Run {
    pub fn point(&self, along: i32) -> Point {
        let mut point = [self.line; 2];
        point[self.axis] = along;
        point
    }

    pub fn side(&self, room: usize) -> usize {
        usize::from(self.sides[1] == Some(room))
    }

    pub fn matches(&self, first: usize, second: usize) -> bool {
        self.sides.contains(&Some(first)) && self.sides.contains(&Some(second))
    }

    pub fn key(&self) -> String {
        format!(
            "wall-{}-{}-{}-{}",
            self.axis, self.line, self.span.start, self.span.end
        )
    }

    pub fn runs_along_street(&self, min: Point) -> bool {
        self.axis == 0 && self.line == min[1] && self.sides[1].is_none()
    }

    pub fn is_envelope(&self, min: Point, max: Point) -> bool {
        let orthogonal = 1 - self.axis;
        self.line == min[orthogonal] || self.line == max[orthogonal]
    }
}

pub(super) fn ring(points: &[Point]) -> Vec<[f64; 3]> {
    points
        .iter()
        .map(|&p| {
            let [x, y] = metres(p);
            [x, y, 0.]
        })
        .collect()
}

pub(super) fn rooms<'a>(
    interior: &'a Node,
    min: Point,
    max: Point,
    floor: f64,
    ceiling_limit: f64,
) -> Result<Vec<Room<'a>>, Diagnostic> {
    let mut declarations: Vec<_> = interior
        .children
        .iter()
        .filter(|n| n.kind == "room")
        .collect();
    declarations.sort_by(|a, b| a.id.cmp(&b.id));
    if declarations.is_empty() || declarations.len() > 32 {
        return Err(room_error(
            interior,
            "Declare between one and 32 ground-floor rooms.",
        ));
    }
    let mut rooms: Vec<Room> = Vec::new();
    for source in declarations {
        if source.id == "exterior" {
            return Err(room_error(
                source,
                "The ID exterior identifies the outdoors.",
            ));
        }
        let Some(Value::PlanPoints(points)) = source.attributes.get("footprint") else {
            return Err(room_error(source, "A room needs a plan footprint."));
        };
        let mut outline: Vec<_> = points.iter().copied().map(lattice).collect();
        if outline.len() > 64
            || outline
                .iter()
                .any(|p| (0..2).any(|i| p[i] < min[i] || p[i] > max[i]))
            || outline
                .iter()
                .zip(outline.iter().cycle().skip(1))
                .any(|(a, b)| (a[0] == b[0]) == (a[1] == b[1]))
        {
            return Err(room_error(
                source,
                "Use a simple orthogonal room footprint within the usable shell, with at most 64 corners.",
            ));
        }
        let footprint = ring(&outline);
        triangulate(vec![footprint.clone()], &[], &[])
            .map_err(|message| room_error(source, message))?;
        if area(&footprint) < 0. {
            outline.reverse();
        }
        for other in &rooms {
            if !clipping::intersect_profiles(
                &[ring(&other.outline)],
                std::slice::from_ref(&footprint),
            )
            .is_empty()
            {
                return Err(room_error(
                    source,
                    format!("Room overlaps {}.", other.source.id),
                ));
            }
        }
        let height = source.number("ceiling-height", 2.70);
        let ceiling = floor + height;
        if !(2.52..=3.60).contains(&height) || ceiling > ceiling_limit {
            return Err(room_error(
                source,
                "Clear ceiling height must be 2.52–3.60 m and fit below the shell's ceiling limit.",
            ));
        }
        rooms.push(Room {
            source,
            outline,
            ceiling,
            commons: source.text("role") == Some("commons"),
        });
    }
    Ok(rooms)
}

pub(super) fn runs(rooms: &[Room<'_>]) -> Vec<Run> {
    let mut lines = BTreeMap::<(usize, i32), Vec<(Range<i32>, usize, usize)>>::new();
    for (Room { outline, .. }, room) in rooms.iter().zip(0..) {
        for (&a, &b) in outline.iter().zip(outline.iter().cycle().skip(1)) {
            let axis = usize::from(a[0] == b[0]);
            let other = 1 - axis;
            let forward = a[axis] < b[axis];
            let span = a[axis].min(b[axis])..a[axis].max(b[axis]);
            let side = usize::from(forward == (axis == 1));
            lines
                .entry((axis, a[other]))
                .or_default()
                .push((span, side, room));
        }
    }
    let mut runs: Vec<Run> = Vec::new();
    for ((axis, line), edges) in lines {
        let mut cuts: Vec<_> = edges
            .iter()
            .flat_map(|(span, ..)| [span.start, span.end])
            .collect();
        cuts.sort_unstable();
        cuts.dedup();
        for cut in cuts.windows(2) {
            let mut sides = [None; 2];
            for (span, side, room) in &edges {
                if span.start <= cut[0] && span.end >= cut[1] {
                    sides[*side] = Some(*room);
                }
            }
            if sides == [None; 2] {
                continue;
            }
            if let Some(last) = runs.last_mut().filter(|last| {
                last.axis == axis
                    && last.line == line
                    && last.span.end == cut[0]
                    && last.sides == sides
            }) {
                last.span.end = cut[1];
            } else {
                runs.push(Run {
                    axis,
                    line,
                    span: cut[0]..cut[1],
                    sides,
                });
            }
        }
    }
    runs
}

pub(super) fn room_index(
    rooms: &[Room<'_>],
    source: &Node,
    attr: &str,
) -> Result<usize, Diagnostic> {
    let id = source.text(attr).unwrap_or("");
    rooms
        .binary_search_by(|room| room.source.id.as_str().cmp(id))
        .map_err(|_| room_error(source, format!("Unknown room {id}.")))
}

pub(super) fn joined_rooms(
    interior: &Node,
    rooms: &[Room<'_>],
    runs: &[Run],
) -> Result<(Vec<usize>, Vec<bool>), Diagnostic> {
    let mut zones: Vec<_> = (0..rooms.len()).collect();
    let mut joined = vec![false; runs.len()];
    for join in interior
        .children
        .iter()
        .filter(|child| child.kind == "join")
    {
        let from = room_index(rooms, join, "from")?;
        let to = room_index(rooms, join, "to")?;
        let adjacent: Vec<_> = runs
            .iter()
            .enumerate()
            .filter(|(_, run)| run.matches(from, to))
            .collect();
        if from == to || adjacent.len() != 1 {
            return Err(room_error(
                join,
                "An open-plan join needs one continuous common edge.",
            ));
        }
        let index = adjacent[0].0;
        if joined[index] || rooms[from].ceiling != rooms[to].ceiling {
            return Err(room_error(
                join,
                "A join must connect rooms at the same ceiling height and be declared once.",
            ));
        }
        joined[index] = true;
        let old = zones[from].max(zones[to]);
        let new = zones[from].min(zones[to]);
        for zone in &mut zones {
            if *zone == old {
                *zone = new;
            }
        }
    }
    if runs.iter().zip(&joined).any(|(run, joined)| {
        !joined && matches!(run.sides, [Some(a), Some(b)] if zones[a] == zones[b])
    }) {
        return Err(room_error(
            interior,
            "A joined zone must have an open interior without leftover partitions.",
        ));
    }
    Ok((zones, joined))
}
