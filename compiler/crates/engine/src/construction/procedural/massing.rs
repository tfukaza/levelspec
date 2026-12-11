//! A fitted floor stack drives both the physical envelope and the exterior shell.
use super::{Edge, Footprint};
use crate::resolve::MAX_EXPANDED_ELEMENTS;
use superspec_geometry::{
    clipping::intersect_profile,
    math::{area, dot, sub},
    profile::MAX_PROFILE_VERTICES,
};
use superspec_types::{architecture::Node, diagnostic::Diagnostic};

pub(crate) struct MassVolume {
    pub(crate) name: &'static str,
    pub(crate) footprint: Footprint,
    /// Indices into the common level schedule, bottom inclusive and roof exclusive of occupancy.
    pub(crate) first: usize,
    pub(crate) end: usize,
}

impl MassVolume {
    pub(crate) fn profile_id(&self, source_id: &str) -> String {
        if self.first == 0 {
            format!("{source_id}/footprint")
        } else {
            format!("{source_id}/mass/{}/footprint", self.name)
        }
    }
}

pub(crate) struct MassPlan {
    pub(crate) levels: Vec<f64>,
    pub(crate) volumes: Vec<MassVolume>,
    pub(crate) terrace: Footprint,
    pub(in crate::construction) guards: Vec<Edge>,
    pub(crate) bay: f64,
    pub(crate) lobby: Option<MassLobby>,
}

/// The clear porch is outside the sealed interior. Its door, lining and double-height
/// cut share one fit so a visually recessed opening can be approached physically.
#[derive(Clone, Copy)]
pub(crate) struct MassLobby {
    pub(crate) start: f64,
    pub(crate) end: f64,
    pub(crate) glass_depth: f64,
    pub(crate) rear: f64,
}

impl MassLobby {
    pub(crate) const JAMB: f64 = 0.17;
    pub(crate) const FLOOR: f64 = 0.04;
    pub(crate) const HEAD_LINING: f64 = 0.265;

    fn fit(footprint: &Footprint, bay: f64, station: f64) -> Option<Self> {
        if footprint.remaining_profile_vertices() < 4 {
            return None;
        }
        let front = footprint.front_edge();
        let obstacles = front.inward_segments(&footprint.edges);
        const MIN_DEPTH: f64 = 3.6;
        const CLEARANCE: f64 = 0.15;
        // Project just the part of each boundary inside the required lobby depth.
        // Sweeping these intervals examines each clear run once, even on a very long street.
        let mut blocked = Vec::new();
        for &[a, b] in &obstacles {
            if a[1].min(b[1]) >= MIN_DEPTH {
                continue;
            }
            let extent = if (a[1] - b[1]).abs() < 1e-12 {
                [a[0], b[0]]
            } else {
                let at_street = -a[1] / (b[1] - a[1]);
                let at_rear = (MIN_DEPTH - a[1]) / (b[1] - a[1]);
                [at_street.min(at_rear), at_street.max(at_rear)]
                    .map(|t| a[0] + t.clamp(0., 1.) * (b[0] - a[0]))
            };
            blocked.push(extent);
        }
        blocked.sort_by(|a, b| a[0].total_cmp(&b[0]));
        // The end margin keeps the jambs clear of corners. A small separation at an
        // obstacle keeps a bay that merely touches a courtyard out of the clear strip.
        let mut clear = Vec::new();
        let mut from: f64 = 0.4;
        for [left, right] in blocked {
            let to = (left - CLEARANCE - 1e-6).min(front.span - 0.4);
            if to > from {
                clear.push([from, to]);
            }
            from = from.max(right + CLEARANCE + 1e-6);
        }
        if front.span - 0.4 > from {
            clear.push([from, front.span - 0.4]);
        }
        for width in [bay * 2., bay] {
            let center = clear
                .iter()
                .filter_map(|&[left, right]| {
                    let low = left + width * 0.5;
                    let high = right - width * 0.5;
                    if low > high {
                        return None;
                    }
                    footprint.approach.fit([low, high], 2.08, station, bay)
                })
                .min_by(|(ra, a), (rb, b)| {
                    rb.cmp(ra)
                        .then((a - station).abs().total_cmp(&(b - station).abs()))
                });
            let Some((_, center)) = center else {
                continue;
            };
            let start = center - width / 2.;
            let end = center + width / 2.;
            let depth = Edge::strip_depth(start - CLEARANCE, end + CLEARANCE, &obstacles);
            if depth >= MIN_DEPTH {
                let rear = (depth * 0.69).min(7.8);
                return Some(Self {
                    start,
                    end,
                    glass_depth: (rear * 0.37).min(2.25),
                    rear,
                });
            }
        }
        None
    }
}

/// Bounds of a clipping window in authored frontage coordinates (along, inward).
#[derive(Clone, Copy)]
struct Window {
    left: f64,
    right: f64,
    near: f64,
    far: f64,
}

impl Window {
    fn around(foot: &Footprint) -> Self {
        let front = foot.front_edge();
        let mut result = Self {
            left: 0.,
            right: front.span,
            near: 0.,
            far: 0.,
        };
        for &point in &foot.rings[0] {
            let x = front.station(point);
            let y = -dot(sub(point, front.start), front.outward);
            result.left = result.left.min(x);
            result.right = result.right.max(x);
            result.near = result.near.min(y);
            result.far = result.far.max(y);
        }
        // Put the window's free edges clear of the authored boundary.
        Self {
            left: result.left - 1.,
            right: result.right + 1.,
            near: result.near - 1.,
            far: result.far + 1.,
        }
    }

    fn clip(self, foot: &Footprint) -> Option<Footprint> {
        let front = foot.front_edge();
        let rect = [
            front.at(self.left, -self.near, 0.),
            front.at(self.right, -self.near, 0.),
            front.at(self.right, -self.far, 0.),
            front.at(self.left, -self.far, 0.),
        ];
        // A cut through a concavity or courtyard can yield several islands. A wing must
        // be connected; joining them into a single ring would fill the intervening void.
        let mut components = intersect_profile(&foot.rings, &rect);
        if components.len() != 1 {
            return None;
        }
        let rings = components.pop()?;
        if rings.is_empty() || rings.iter().map(Vec::len).sum::<usize>() > MAX_PROFILE_VERTICES {
            return None;
        }
        let mut fitted = Footprint::from_rings(rings);
        // Inherit the street direction even when the original frontage has been cut away.
        let aligned = fitted
            .edges
            .iter()
            .filter(|edge| edge.ring == 0 && dot(edge.outward, front.outward) > 0.95)
            .max_by(|a, b| a.span.total_cmp(&b.span));
        if let Some(edge) = aligned {
            fitted.front = edge.index;
        }
        Some(fitted)
    }
}

impl MassPlan {
    pub(super) fn fit(
        source: &Node,
        foot: &Footprint,
        height: f64,
        floors: usize,
    ) -> Result<Option<Self>, Diagnostic> {
        let hint = source.text("massing").unwrap_or("auto");
        let front = foot.front_edge();
        if floors < 4
            || (hint == "auto" && floors < 6)
            || height / (floors as f64) < 2.7
            || front.span < 18.
        {
            return Ok(None);
        }
        // The visible exterior requires at least one generated part per storey.
        if floors > MAX_EXPANDED_ELEMENTS {
            return Err(source.fail(
                "AML_COMPLEXITY",
                "Building storeys exceed the element expansion budget.",
            ));
        }
        let seed = source.number("seed", 0.) as u32;
        let count = (front.span / (5.1 + f64::from(seed % 4) * 0.2))
            .round()
            .max(3.) as usize;
        let bay = front.span / count as f64;
        let bounds = Window::around(foot);
        let want_split = hint == "split"
            || (hint == "auto" && count >= 8 && bounds.far - 1. >= front.span * 0.42);
        let fit = if want_split {
            Self::split(foot, bounds, floors, count, bay, seed)
        } else {
            None
        };
        let Some(mut plan) = fit.or_else(|| Self::stepped(foot, bounds, floors, bay, seed)) else {
            return Ok(None);
        };
        if !source.boolean("entrance", true) {
            plan.lobby = None;
        }
        // A taller street floor leaves all regular floors on one exact common datum.
        let normal = height / (floors as f64 + 0.38);
        plan.levels = (0..=floors)
            .map(|level| match level {
                0 => 0.,
                n if n == floors => height,
                n => (n as f64 + 0.38) * normal,
            })
            .collect();
        Ok(Some(plan))
    }

    fn stepped(
        foot: &Footprint,
        bounds: Window,
        floors: usize,
        bay: f64,
        seed: u32,
    ) -> Option<Self> {
        let front = foot.front_edge();
        let upper = Window {
            near: bay,
            ..bounds
        }
        .clip(foot)?;
        let terrace = Window { far: bay, ..bounds }.clip(foot)?;
        if !office_plate(&upper, bay) || usable_area(&terrace) < bay * front.span * 0.55 {
            return None;
        }
        let position = if seed & 1 == 0 {
            front.span - 1.5 * bay
        } else {
            1.5 * bay
        };
        Some(Self::new(
            foot,
            floors - 2,
            terrace,
            bay,
            position,
            vec![MassVolume {
                name: "upper",
                footprint: upper,
                first: floors - 2,
                end: floors,
            }],
        ))
    }

    fn split(
        foot: &Footprint,
        bounds: Window,
        floors: usize,
        count: usize,
        bay: f64,
        seed: u32,
    ) -> Option<Self> {
        // Even narrow sites need room for two office bars and a daylight slot.
        if count < 7 {
            return None;
        }
        let gap_bays = if count >= 9 { 2 } else { 1 };
        let left_bays = (count - gap_bays + (seed as usize & 1)) / 2;
        let left = left_bays as f64 * bay;
        let right = left + gap_bays as f64 * bay;
        let west = Window {
            right: left,
            ..bounds
        }
        .clip(foot)?;
        let east = Window {
            left: right,
            ..bounds
        }
        .clip(foot)?;
        let terrace = Window {
            left,
            right,
            ..bounds
        }
        .clip(foot)?;
        if !office_plate(&west, bay)
            || !office_plate(&east, bay)
            || usable_area(&terrace) < 2. * bay * bay
        {
            return None;
        }
        let west_top = floors - (seed as usize & 1);
        let east_top = floors - usize::from(west_top == floors);
        Some(Self::new(
            foot,
            2,
            terrace,
            bay,
            (left + right) * 0.5,
            vec![
                MassVolume {
                    name: "west",
                    footprint: west,
                    first: 2,
                    end: west_top,
                },
                MassVolume {
                    name: "east",
                    footprint: east,
                    first: 2,
                    end: east_top,
                },
            ],
        ))
    }

    fn new(
        foot: &Footprint,
        podium: usize,
        terrace: Footprint,
        bay: f64,
        lobby_station: f64,
        upper: Vec<MassVolume>,
    ) -> Self {
        // Only the part of the terrace on the original perimeter overlooks a drop.
        // A courtyard edge can coincide with just the middle of a long setback.
        let guards = terrace
            .edges
            .iter()
            .flat_map(|edge| {
                edge.shared_spans(foot).into_iter().map(|[a, b]| Edge {
                    start: edge.at(a, 0., 0.),
                    end: edge.at(b, 0., 0.),
                    span: b - a,
                    ..edge.clone()
                })
            })
            .collect();
        let mut volumes = vec![MassVolume {
            name: "base",
            footprint: foot.clone(),
            first: 0,
            end: podium,
        }];
        volumes.extend(upper);
        let lobby = MassLobby::fit(foot, bay, lobby_station);
        Self {
            levels: vec![],
            volumes,
            terrace,
            guards,
            bay,
            lobby,
        }
    }
}

impl Edge {
    /// Intervals on this edge shared with a polygon boundary, in local metres.
    pub(in crate::construction) fn shared_spans(&self, footprint: &Footprint) -> Vec<[f64; 2]> {
        const TOLERANCE: f64 = 0.000_01;
        let on_line = |p| dot(sub(p, self.start), self.outward).abs() <= TOLERANCE;
        let mut spans: Vec<_> = footprint
            .edges
            .iter()
            .filter_map(|other| {
                if !on_line(other.start) || !on_line(other.end) {
                    return None;
                }
                let a = self.station(other.start);
                let b = self.station(other.end);
                let (lo, hi) = (a.min(b).max(0.), a.max(b).min(self.span));
                (hi - lo > TOLERANCE).then_some([lo, hi])
            })
            .collect();
        spans.sort_by(|a, b| a[0].total_cmp(&b[0]));
        let mut joined: Vec<[f64; 2]> = Vec::new();
        for span in spans {
            if let Some(last) = joined.last_mut()
                && span[0] <= last[1] + TOLERANCE
            {
                last[1] = last[1].max(span[1]);
            } else {
                joined.push(span);
            }
        }
        joined
    }
}

fn usable_area(foot: &Footprint) -> f64 {
    area(&foot.rings[0]).abs()
        - foot.rings[1..]
            .iter()
            .map(|ring| area(ring).abs())
            .sum::<f64>()
}

fn office_plate(foot: &Footprint, bay: f64) -> bool {
    foot.front_edge().span >= 2. * bay - 0.001
        && foot.has_frontage_depth(1.4 * bay)
        && usable_area(foot) >= 4. * bay * bay
}

#[cfg(test)]
mod tests {
    use super::*;

    fn plan(input: &str, floors: usize, seed: u32) -> Option<MassPlan> {
        let xml = format!(
            r#"<architecture version="1" id="site"><building id="sample" floors="{floors}" seed="{seed}" {input}</building></architecture>"#
        );
        let document = superspec_aml::architecture::parse(&xml).unwrap();
        let building = &document.elements[0];
        MassPlan::fit(
            building,
            &Footprint::new(building).unwrap(),
            floors as f64 * 4.,
            floors,
        )
        .unwrap()
    }

    #[test]
    fn auto_and_hints_keep_exact_levels_and_exposed_terrace_across_seeds() {
        for seed in 0..8 {
            let step = plan(r#"width="54" depth="20">"#, 7, seed).unwrap();
            assert_eq!(step.volumes.len(), 2);
            assert_eq!(step.levels.len(), 8);
            assert_eq!(step.levels[7], 28.);
            assert!(step.levels[1] > step.levels[2] - step.levels[1]);
            assert_eq!(step.volumes[1].first, 5);
            assert!(step.terrace.contains_xy([27., 2., 0.]));
            assert!(step.volumes[1].footprint.contains_xy([27., 12., 0.]));
            assert!(!step.volumes[1].footprint.contains_xy([27., 2., 0.]));
            assert_eq!(step.guards.len(), 3);
            let split = plan(r#"width="62" depth="32">"#, 7, seed).unwrap();
            assert_eq!(split.volumes.len(), 3);
            assert_eq!(split.volumes[0].end, 2);
            assert_ne!(split.volumes[1].end, split.volumes[2].end);
            for (volume, x) in [(1, 7.), (2, 55.)] {
                assert!(split.volumes[volume].footprint.contains_xy([x, 16., 0.]));
                assert!(!split.volumes[volume].footprint.contains_xy([31., 16., 0.]));
            }
            assert!(split.terrace.contains_xy([31., 16., 0.]));
            assert_eq!(split.guards.len(), 2);
            let lobby = split.lobby.unwrap();
            assert!((lobby.start..lobby.end).contains(&31.));
            assert!(lobby.glass_depth > 1. && lobby.rear > lobby.glass_depth);
        }
        assert!(plan(r#"width="60" depth="32">"#, 5, 0).is_none());
        assert_eq!(
            plan(r#"width="28" depth="22" massing="split">"#, 5, 0)
                .unwrap()
                .volumes
                .len(),
            2
        );
        assert!(plan(r#"width="22" depth="6" massing="split">"#, 7, 0).is_none());
    }

    #[test]
    fn courtyard_on_setback_gets_a_guard_along_its_open_span() {
        let input =
            r#"width="55" depth="24" massing="stepped"><hole points="22 5.5;33 5.5;33 15;22 15"/>"#;
        let plan = plan(input, 7, 2).unwrap();
        let guard = plan
            .guards
            .iter()
            .filter(|edge| {
                [edge.start, edge.end]
                    .iter()
                    .all(|p| (p[1] - 5.5).abs() < 0.001)
            })
            .collect::<Vec<_>>();
        assert_eq!(guard.len(), 1);
        assert!((guard[0].span - 11.).abs() < 0.001);
        assert!((guard[0].start[0].min(guard[0].end[0]) - 22.).abs() < 0.001);
    }

    #[test]
    fn lobby_moves_to_a_clear_bay_when_a_courtyard_blocks_the_preferred_end() {
        for (seed, hole, left, right) in [
            (12, "40,1.6;52,1.6;52,5.4;40,5.4", 40., 52.),
            (13, "2,1.6;14,1.6;14,5.4;2,5.4", 2., 14.),
        ] {
            let input =
                format!(r#"width="54" depth="24" massing="stepped"><hole points="{hole}"/>"#);
            let plan = plan(&input, 7, seed).unwrap();
            let lobby = plan
                .lobby
                .expect("the rest of the frontage can fit a lobby");
            assert!((lobby.end - lobby.start - 2. * plan.bay).abs() < 1e-8);
            assert!(lobby.end + 0.15 < left || lobby.start - 0.15 > right);
            let preferred = if seed == 12 {
                54. - 1.5 * plan.bay
            } else {
                1.5 * plan.bay
            };
            let shift = ((lobby.start + lobby.end) * 0.5 - preferred) / plan.bay;
            assert!((shift - shift.round()).abs() < 1e-8);
            assert!((2.0..=4.0).contains(&shift.abs()));
        }
    }

    #[test]
    fn rotated_concave_outline_and_either_hole_winding_survive_the_cut() {
        // Clockwise front along the left edge, local inward in world +X. The upper
        // outline has a notch on the right, plus one hole that the cut must preserve.
        for hole in ["12,9;16,9;16,14;12,14", "12,14;16,14;16,9;12,9"] {
            let input = format!(
                r#"footprint="0,0;0,50;24,50;24,34;20,34;20,0" front-edge="0" massing="stepped"><hole points="{hole}"/>"#
            );
            let plan = plan(&input, 7, 3).unwrap();
            assert_eq!(plan.volumes.len(), 2);
            let upper = &plan.volumes[1].footprint;
            for empty in [[14., 11., 0.], [22., 25., 0.], [2., 25., 0.]] {
                assert!(!upper.contains_xy(empty));
            }
            assert!(upper.contains_xy([22., 40., 0.]));
            assert!(plan.terrace.contains_xy([2., 25., 0.]));
            assert_eq!(upper.rings.len(), 2);
        }
    }

    #[test]
    fn disconnected_upper_and_terrace_fragments_fall_back_to_compact() {
        // A shallow frontage connects two deep wings. Cutting one bay behind it
        // produces two islands, which cannot be a single stepped upper storey.
        assert!(plan(r#"footprint="0,0;42,0;42,20;34,20;34,4;8,4;8,20;0,20" front-edge="0" massing="stepped">"#, 7, 1).is_none());
    }
}
