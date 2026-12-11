//! Resolves a Kowloon lot into the controls of its shipped ItemSpec building.
use crate::itemspec::definition::Values;
use serde_json::json;
use superspec_types::{architecture::Node, rng::SeededRng};

const FACADES: &[&str] = &["shophouse", "verandah", "postwar"];
const TRADES: &[&str] = &[
    "provisions",
    "grocer",
    "greengrocer",
    "hardware",
    "herbalist",
    "roast",
];
const FINISHES: &[&[&str]] = &[
    &["#c88a76", "#bca781", "#b7a58b", "#abb79b", "#c1b1a0"],
    &["#e4d3ae", "#c2b8a2", "#bbb59d", "#a5b5a8", "#d4bd9b"],
    &["#93b5b7", "#a6ada2", "#b1afa2", "#a2b3a2", "#bec0af"],
];

pub(super) fn resolve(node: &Node, edges: usize, road_sides: &[usize]) -> Result<Values, String> {
    let seed = node.optional_number("seed").map_or_else(
        || SeededRng::from_text(&node.id).next_u32() % 100_001,
        |value| value as u32,
    );
    let mut rng = SeededRng::from_text(&format!("kowloon-building:{seed}"));
    let family = rng.integer(0, FACADES.len() - 1);
    let facade = node.text("facade").unwrap_or(FACADES[family]);
    let family = FACADES
        .iter()
        .position(|name| *name == facade)
        .ok_or("Unknown building facade.")?;
    let start = node.number("start-floor", 1.) as usize;
    let [min_floors, max_floors] = if let Some(range) = node.text("floors") {
        let (first, last) = range.split_once('-').expect("admitted floor range");
        [
            first.parse().expect("admitted minimum"),
            last.parse().expect("admitted maximum"),
        ]
    } else {
        [[3, 5], [3, 6], [4, 8]][family]
    };
    let floors = node.number("floors", rng.integer(min_floors, max_floors) as f64) as usize;
    let color = rng.pick(FINISHES[family]);
    let paint = node.text("paint").unwrap_or(color);
    let chosen_projection = rng.pick(&[
        "none",
        "none",
        "cantilever",
        "cantilever",
        "staggered",
        "overbuild",
        "overbuild",
    ]);
    let projection = node.text("projection").unwrap_or(if family == 1 {
        "none"
    } else {
        chosen_projection
    });
    let corner = node
        .text("corner")
        .unwrap_or(if family == 1 { "round" } else { "square" });
    let sides = if let Some(source) = node.text("street-sides") {
        let mut sides = Vec::new();
        for token in source.split_whitespace() {
            let edge = index(token, edges, "street side")?;
            if sides.contains(&edge) {
                return Err("Street sides cannot repeat an edge.".into());
            }
            sides.push(edge);
        }
        if sides.is_empty() {
            return Err("Street sides require one or more footprint edge numbers.".into());
        }
        sides
    } else if !road_sides.is_empty() {
        road_sides.to_vec()
    } else {
        let first = if node.text("facade").is_some() {
            0
        } else {
            rng.integer(0, edges - 1)
        };
        if family == 1 || matches!(node.text("corner"), Some("round" | "chamfer")) {
            vec![first, (first + 1) % edges]
        } else {
            vec![first]
        }
    };
    let primary = sides[0];
    let streets = (0..edges)
        .map(|edge| sides.contains(&edge))
        .collect::<Vec<_>>();
    let mut trades = vec![Vec::<&str>::new(); edges];
    for side in sides {
        let trade = rng.pick(TRADES);
        trades[side].push(if side == primary {
            node.text("front-trade").unwrap_or(trade)
        } else {
            trade
        });
    }
    let balconies = balcony_grids(node.text("balconies"), edges, start, floors)?;
    let mut values = super::city::facades()
        .get(facade)
        .ok_or("Unknown building facade.")?
        .clone();
    values.extend([
        ("seed".into(), json!(seed)),
        ("floors".into(), json!(floors)),
        ("startFloor".into(), json!(start)),
        ("paint".into(), json!(paint)),
        ("facadeLayout".into(), json!(facade)),
        ("sharedKit".into(), json!(true)),
        ("projection".into(), json!(projection)),
        ("primaryEdge".into(), json!(primary)),
        ("streets".into(), json!(streets)),
        ("tradePlans".into(), json!(trades)),
        ("proceduralBalconies".into(), json!(true)),
        ("balconyGrids".into(), json!(balconies)),
        (
            "cornerStyle".into(),
            json!(if corner == "round" {
                "round"
            } else {
                "chamfer"
            }),
        ),
        (
            "cut".into(),
            json!(match corner {
                "round" => 1.45,
                "chamfer" => 0.55,
                _ => 0.,
            }),
        ),
        ("roofClutter".into(), json!(rng.float(0.3, 0.78))),
        ("aerials".into(), json!(rng.integer(1, 3))),
    ]);
    Ok(values)
}

fn index(value: &str, limit: usize, label: &str) -> Result<usize, String> {
    value
        .parse::<usize>()
        .ok()
        .filter(|&v| (1..=limit).contains(&v))
        .map(|n| n - 1)
        .ok_or_else(|| format!("Each {label} must be a one-based number through {limit}."))
}

fn balcony_grids(
    source: Option<&str>,
    edges: usize,
    start: usize,
    floors: usize,
) -> Result<Vec<Vec<Vec<u8>>>, String> {
    let Some(source) = source else {
        return Ok(vec![]);
    };
    let mut divisions = std::collections::BTreeMap::<(usize, usize), Vec<u8>>::new();
    for token in source.split(';') {
        let parts = token.trim().split(':').collect::<Vec<_>>();
        let (edge, floor, bay, state) = match parts.as_slice() {
            [edge, floor, state] => (*edge, *floor, None, *state),
            [edge, floor, bay, state] => (*edge, *floor, Some(*bay), *state),
            _ => {
                return Err("Use edge:floor:on/off or edge:floor:bay:on/off for balconies.".into());
            }
        };
        let edge = index(edge, edges, "balcony edge")?;
        let first_upper = start.max(2);
        let floor = (index(floor, start + floors - 1, "balcony floor")? + 1)
            .checked_sub(first_upper)
            .ok_or_else(|| {
                format!("Balcony overrides for this section start on floor {first_upper}.")
            })?;
        let value = match state {
            "on" => 2,
            "off" => 1,
            _ => return Err("A balcony state must be on or off.".into()),
        };
        let row = divisions.entry((edge, floor)).or_default();
        if let Some(bay) = bay {
            let bay = index(bay, 12, "balcony bay")?;
            if row.len() == 1 || row.get(bay).is_some_and(|&entry| entry != 0) {
                return Err("Conflicting balcony overrides for the same edge and floor.".into());
            }
            row.resize(row.len().max(bay + 1).max(2), 0);
            row[bay] = value;
        } else if row.is_empty() {
            row.push(value);
        } else {
            return Err("Conflicting balcony overrides for the same edge and floor.".into());
        }
    }
    let mut grid = vec![Vec::new(); edges];
    for ((edge, floor), row) in divisions {
        grid[edge].resize_with(floor + 1, Vec::new);
        grid[edge][floor] = row;
    }
    Ok(grid)
}
