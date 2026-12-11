//! Shared baked plants and fitted mesh garments; source assets remain renderer-independent data.
use super::{
    fixture::Fixture,
    household,
    pen::{PatchVertex, Tint},
};
use crate::materialspec::color::shade;
use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, sync::OnceLock};
use superspec_geometry::{
    V3,
    math::{cos, hypot, length, sin},
};
use superspec_graphics::GraphicsDetail;
use superspec_types::color::srgb;
use superspec_types::rng::SeededRng;
#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Plant {
    RubberPlant,
    TrailingPothos,
    SnakePlant,
}
impl Plant {
    fn name(self) -> &'static str {
        match self {
            Self::RubberPlant => "rubber-plant",
            Self::TrailingPothos => "trailing-pothos",
            Self::SnakePlant => "snake-plant",
        }
    }
}
#[derive(Clone, Copy, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum GarmentName {
    HangingShirt,
    HangingTrousers,
    HangingBedsheet,
}
impl GarmentName {
    fn name(self) -> &'static str {
        match self {
            Self::HangingShirt => "hanging-shirt",
            Self::HangingTrousers => "hanging-trousers",
            Self::HangingBedsheet => "hanging-bedsheet",
        }
    }
}
#[derive(Clone, Copy, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Support {
    Line,
    Pole,
    Hanger,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Garment {
    pub asset: GarmentName,
    pub width: f64,
    pub drop: f64,
    pub scale: f64,
    pub support: Support,
    pub tint: V3,
}
#[derive(Clone, Copy, Debug, Deserialize)]
pub struct Room {
    pub width: f64,
    pub drop: f64,
}
#[derive(Deserialize)]
struct Asset {
    faces: Vec<Vec<[f64; 11]>>,
    width: f64,
    drop: f64,
    anchors: Option<[V3; 2]>,
}
fn asset(name: &str) -> Result<&'static Asset, String> {
    static CATALOG: OnceLock<Result<BTreeMap<String, Asset>, String>> = OnceLock::new();
    let catalog = CATALOG
        .get_or_init(|| {
            let assets: BTreeMap<String, Asset> =
                serde_json::from_str(include_str!("assets/balcony-props.json"))
                    .map_err(|e| e.to_string())?;
            if assets.len() != 6
                || assets.values().any(|a| {
                    a.faces.len() > 10000
                        || !a.width.is_finite()
                        || a.width <= 0.
                        || !a.drop.is_finite()
                        || a.drop < 0.
                        || a.faces.iter().any(|f| {
                            !(3..=16).contains(&f.len())
                                || f.iter().flatten().any(|v| !v.is_finite())
                        })
                })
            {
                return Err("Invalid embedded balcony asset catalog.".into());
            }
            Ok(assets)
        })
        .as_ref()
        .map_err(Clone::clone)?;
    catalog
        .get(name)
        .ok_or_else(|| format!("Missing embedded balcony asset {name}."))
}
fn point(p: V3) -> bool {
    p.iter().all(|v| v.is_finite() && v.abs() <= 10000.)
}
fn emit(
    drawing: &mut Fixture<'_, '_>,
    slot: &str,
    face: &[[f64; 11]],
    points: &[V3],
    normals: &[V3],
    tint: V3,
    textured: bool,
) -> Result<(), String> {
    let hint = normals
        .iter()
        .fold([0.; 3], |a, n| std::array::from_fn(|i| a[i] + n[i]));
    if drawing.mesh.surveying() {
        return drawing.pen.face(
            drawing.mesh,
            slot,
            points,
            hint,
            &Tint::Color([1.; 3]),
            1.,
            None,
            None,
        );
    }
    let uv: Vec<_> = face.iter().map(|v| [v[6], v[7]]).collect();
    let sampled = |p: V3| {
        let i = points
            .iter()
            .position(|v| *v == p)
            .ok_or("Missing balcony corner.")?;
        Ok(std::array::from_fn(|axis| tint[axis] * face[i][8 + axis]))
    };
    drawing.pen.face(
        drawing.mesh,
        slot,
        points,
        hint,
        &if textured {
            Tint::Color(tint)
        } else {
            Tint::Field(&sampled)
        },
        1.,
        Some(&uv),
        Some(normals),
    )
}
/// The share of a plant's surface its reduced levels keep, largest faces first: levels 1, 2.
const KEPT_AREA: [f64; 2] = [0.75, 0.5];

/// Which faces of a plant each reduced level draws: the largest, in the asset's own order,
/// until they cover [`KEPT_AREA`] of its surface.
fn largest(name: Plant) -> Result<&'static [Vec<bool>; 2], String> {
    static KEPT: OnceLock<Result<BTreeMap<&'static str, [Vec<bool>; 2]>, String>> = OnceLock::new();
    KEPT.get_or_init(|| {
        [Plant::RubberPlant, Plant::TrailingPothos, Plant::SnakePlant]
            .into_iter()
            .map(|plant| {
                let faces = &asset(plant.name())?.faces;
                let areas: Vec<f64> = faces
                    .iter()
                    .map(|face| {
                        let at = |i: usize| [face[i][0], face[i][1], face[i][2]];
                        (1..face.len() - 1)
                            .map(|i| {
                                let (a, b, c) = (at(0), at(i), at(i + 1));
                                let u: V3 = std::array::from_fn(|k| b[k] - a[k]);
                                let v: V3 = std::array::from_fn(|k| c[k] - a[k]);
                                length([
                                    u[1] * v[2] - u[2] * v[1],
                                    u[2] * v[0] - u[0] * v[2],
                                    u[0] * v[1] - u[1] * v[0],
                                ]) / 2.
                            })
                            .sum()
                    })
                    .collect();
                let total: f64 = areas.iter().sum();
                let mut order: Vec<usize> = (0..faces.len()).collect();
                // Ties keep the asset's order, so the choice is the same on every platform.
                order.sort_by(|a, b| areas[*b].total_cmp(&areas[*a]).then(a.cmp(b)));
                let kept = KEPT_AREA.map(|share| {
                    let mut kept = vec![false; faces.len()];
                    let mut covered = 0.;
                    for index in &order {
                        if covered >= total * share {
                            break;
                        }
                        kept[*index] = true;
                        covered += areas[*index];
                    }
                    kept
                });
                Ok((plant.name(), kept))
            })
            .collect()
    })
    .as_ref()
    .map_err(Clone::clone)?
    .get(name.name())
    .ok_or_else(|| format!("Missing embedded balcony asset {}.", name.name()))
}
pub fn plant(
    drawing: &mut Fixture<'_, '_>,
    name: Plant,
    at: V3,
    scale: f64,
    rotation: f64,
    textured: bool,
) -> Result<(), String> {
    plant_scaled(drawing, name, at, [scale; 3], rotation, textured)
}

fn plant_scaled(
    drawing: &mut Fixture<'_, '_>,
    name: Plant,
    at: V3,
    scale: V3,
    rotation: f64,
    textured: bool,
) -> Result<(), String> {
    if !point(at)
        || scale.iter().any(|v| !(0.001..=100.).contains(v))
        || !rotation.is_finite()
        || rotation.abs() > 1e6
    {
        return Err("Plant placement requires finite bounded pose and positive scale.".into());
    }
    let source = asset(name.name())?;
    let c = cos(rotation);
    let s = sin(rotation);
    let turn = |x: f64, y: f64, z: f64| [c * x - s * y, s * x + c * y, z];
    let uniform = scale[0] == scale[1] && scale[1] == scale[2];
    // A reduced level keeps the plant's largest faces: the pot's sides and the broad leaves
    // that carry its shape and colour, and none of the small ones between them.
    let kept = match drawing.mesh.graphics_detail() {
        GraphicsDetail::Full | GraphicsDetail::Ultra => None,
        GraphicsDetail::Low => Some(&largest(name)?[0]),
        GraphicsDetail::VeryLow => Some(&largest(name)?[1]),
    };
    for (index, face) in source.faces.iter().enumerate() {
        if kept.is_some_and(|kept| !kept[index]) {
            continue;
        }
        let points: Vec<_> = face
            .iter()
            .map(|v| {
                let p = if uniform {
                    turn(v[0], v[1], v[2]).map(|axis| axis * scale[0])
                } else {
                    turn(v[0] * scale[0], v[1] * scale[1], v[2] * scale[2])
                };
                std::array::from_fn(|i| at[i] + p[i])
            })
            .collect();
        let normals: Vec<_> = face
            .iter()
            .map(|v| {
                if uniform {
                    return turn(v[3], v[4], v[5]);
                }
                let normal = turn(v[3] / scale[0], v[4] / scale[1], v[5] / scale[2]);
                let size = length(normal);
                normal.map(|axis| axis / size)
            })
            .collect();
        emit(
            drawing,
            "balcony-plants",
            face,
            &points,
            &normals,
            [1.; 3],
            textured,
        )?;
    }
    Ok(())
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub(super) enum DeckContents {
    Plants,
    Towel,
    Pole,
    Rack,
    BarePole,
}

#[derive(Clone, Copy)]
pub(super) enum DeckRail {
    Parapet,
    Steel,
}

impl DeckRail {
    fn section(self) -> (f64, f64, f64) {
        // Outer edge, section width, and top in the balcony's outward-facing frame.
        match self {
            Self::Parapet => (1.22, 0.075, 0.795),
            Self::Steel => (1.205, 0.04, 1.1),
        }
    }
}

/// Furnish a 1.22 m balcony deck. X=0 is beside the window, clear of the access door.
pub(super) fn dress_deck(
    drawing: &mut Fixture<'_, '_>,
    contents: DeckContents,
    rail: DeckRail,
    rack_height: f64,
    rng: &mut SeededRng,
) -> Result<(), String> {
    match contents {
        DeckContents::Plants => deck_planters(drawing, rail, rng),
        DeckContents::Towel => deck_towel(drawing, rail, rng),
        DeckContents::Pole => {
            let reach = rng.float(1.27, 1.57);
            household::drying_pole_with(drawing, -0.355, 1.99, reach, rng, None, true, 1.4)
        }
        DeckContents::Rack => {
            let depth = rng.float(0.60, 0.78);
            household::drying_rack_with(
                drawing,
                [-0.355, 0.53],
                rack_height,
                depth,
                rng,
                None,
                true,
                1.45,
            )
        }
        DeckContents::BarePole => {
            let x = -0.355;
            let z = 1.92;
            let reach = rng.float(1.19, 1.44);
            drawing.tube(
                "paint",
                &[[x, 0., z], [x, reach, z + reach * 0.12]],
                0.016,
                srgb("#b9a577"),
                7,
            )?;
            drawing.cuboid(
                "metal",
                [x - 0.035, 0., z - 0.045],
                [x + 0.035, 0.015, z + 0.045],
                srgb("#59594f"),
                "b",
            )?;
            drawing.bar(
                "metal",
                [x, 0.01, z - 0.026],
                [x, 0.18, z + 0.02],
                0.025,
                srgb("#747367"),
            )
        }
    }
}

fn deck_planters(
    drawing: &mut Fixture<'_, '_>,
    rail: DeckRail,
    rng: &mut SeededRng,
) -> Result<(), String> {
    let tall = rng.pick(&[Plant::RubberPlant, Plant::SnakePlant]);
    let tall_x = rng.float(0.06, 0.15);
    plant_scaled(
        drawing,
        tall,
        [tall_x, rng.float(0.72, 0.80), 0.],
        [1.05, 1.05, rng.float(1.70, 1.98)],
        rng.float(0., std::f64::consts::TAU),
        true,
    )?;
    let small_x = rng.float(-0.41, -0.29);
    let small_y = rng.float(0.83, 0.94);
    let small_scale = rng.float(0.61, 0.83);
    let saucer = rng.chance(0.55);
    if saucer {
        drawing.drum(
            "paint",
            [small_x, small_y, 0.],
            0.155 * small_scale,
            0.022,
            srgb(rng.pick(&["#8d5a45", "#7e5a4c", "#9b8e75"])),
            14,
        )?;
    }
    plant(
        drawing,
        Plant::TrailingPothos,
        [small_x, small_y, if saucer { 0.022 } else { 0. }],
        small_scale,
        rng.float(0., std::f64::consts::TAU),
        true,
    )?;
    if matches!(rail, DeckRail::Parapet) && rng.chance(0.60) {
        rail_trough(drawing, rail, rng)?;
    }
    Ok(())
}

fn rail_trough(
    drawing: &mut Fixture<'_, '_>,
    rail: DeckRail,
    rng: &mut SeededRng,
) -> Result<(), String> {
    let (front, thickness, top) = rail.section();
    let width = rng.float(0.40, 0.54);
    let left = -width / 2.;
    let right = width / 2.;
    let back = front + 0.014;
    let lip = front + 0.204;
    let bottom = top - 0.21;
    let rim = top - 0.07;
    let finish = srgb(rng.pick(&["#ac7460", "#a28a6f", "#758479", "#7e584d"]));
    drawing.cuboid(
        "paint",
        [left, back, bottom],
        [right, lip, rim],
        finish,
        "u",
    )?;
    drawing.cuboid(
        "paint",
        [left + 0.01, back + 0.01, rim - 0.028],
        [right - 0.01, lip - 0.01, rim - 0.015],
        srgb("#514836"),
        "d",
    )?;
    for x in [left + 0.065, right - 0.065] {
        let mount = srgb("#686b60");
        let path = [
            [x, front - thickness - 0.009, top - 0.115],
            [x, front - thickness - 0.009, top + 0.013],
            [x, back - 0.006, top + 0.013],
            [x, back - 0.006, bottom - 0.009],
            [x, lip + 0.009, bottom - 0.009],
            [x, lip + 0.009, bottom + 0.057],
        ];
        for points in path.windows(2) {
            drawing.bar("metal", points[0], points[1], 0.019, mount)?;
        }
    }
    for x in [left / 2., right / 2.] {
        // Nest the potted source in the liner so only its foliage clears the trough.
        plant(
            drawing,
            Plant::TrailingPothos,
            [x, front + 0.105, rim - 0.11],
            0.58,
            rng.float(0., std::f64::consts::TAU),
            true,
        )?;
    }
    Ok(())
}

fn deck_towel(
    drawing: &mut Fixture<'_, '_>,
    rail: DeckRail,
    rng: &mut SeededRng,
) -> Result<(), String> {
    let (front, thickness, top) = rail.section();
    let width = rng.float(0.52, 0.89);
    let drop = rng.float(0.35, 0.61);
    let phase = rng.float(0., std::f64::consts::TAU);
    let color = srgb(rng.pick(&["#b0c2ca", "#d5b486", "#e2d6c0", "#bc8887"]));
    let section = [
        (-thickness - 0.022, -0.28, 1.),
        (-thickness - 0.014, -0.055, 0.97),
        (-thickness - 0.011, 0., 1.),
        (-thickness + 0.002, 0.013, 1.),
        (-0.005, 0.013, 1.),
        (0.011, 0., 1.),
        (0.015, -0.055, 0.98),
        (0.029, -drop + 0.055, 1.),
        (0.03, -drop + 0.045, 0.78),
        (0.032, -drop + 0.025, 0.78),
        (0.033, -drop + 0.018, 0.94),
        (0.036, -drop, 0.94),
    ];
    let repeat = drawing.repeat("cloth");
    let mut distance = 0.;
    let mut outer = Vec::with_capacity(section.len());
    let mut inner = Vec::with_capacity(section.len());
    for (row, &(y, z, stripe)) in section.iter().enumerate() {
        let before = section[row.saturating_sub(1)];
        let after = section[(row + 1).min(section.len() - 1)];
        if row > 0 {
            distance += hypot(y - before.0, z - before.1);
        }
        let tangent = [after.0 - before.0, after.1 - before.1];
        let length = hypot(tangent[0], tangent[1]);
        let offset = [tangent[1] / length * 0.0015, -tangent[0] / length * 0.0015];
        let fold_gain = (z / -0.18_f64).clamp(0., 1.);
        let mut face = Vec::with_capacity(9);
        let mut back = Vec::with_capacity(9);
        for col in 0..=8 {
            let u = col as f64 / 8.;
            let wave = sin(u * 19. + phase);
            let at = [
                (u - 0.5) * width * (1. - 0.04 * fold_gain),
                front + y + wave * 0.011 * fold_gain,
                top + z + sin(u * 7. + phase) * 0.018 * fold_gain,
            ];
            let uv = [u * width * repeat, distance * repeat];
            let tint = shade(color, stripe * (0.975 + wave * 0.025 * fold_gain));
            face.push(PatchVertex { at, uv, tint });
            back.push(PatchVertex {
                at: [at[0], at[1] + offset[0], at[2] + offset[1]],
                uv,
                tint,
            });
        }
        outer.push(face);
        inner.push(back);
    }
    drawing.pen.patch(drawing.mesh, "cloth", &outer, false)?;
    drawing.pen.patch(drawing.mesh, "cloth", &inner, true)
}

/// The dyes a garment is one of.
pub(super) const DYES: [&str; 6] = [
    "#f2efe8", "#a9c6cf", "#bdc6a4", "#d0a7a1", "#b8abc8", "#d7c695",
];
/// Selects and uniformly fits a garment without changing the RNG on invalid room admission.
pub fn choose(
    rng: &mut SeededRng,
    room: Room,
    support: Support,
) -> Result<Option<Garment>, String> {
    if [room.width, room.drop]
        .iter()
        .any(|v| !v.is_finite() || *v <= 0. || *v > 100.)
    {
        return Err("Garment room requires positive finite dimensions within 100 m.".into());
    }
    let mut names = vec![
        GarmentName::HangingShirt,
        GarmentName::HangingTrousers,
        GarmentName::HangingBedsheet,
    ];
    names.retain(|name| {
        !((support != Support::Line && *name == GarmentName::HangingBedsheet)
            || (support == Support::Pole && *name == GarmentName::HangingShirt))
    });
    for i in (1..names.len()).rev() {
        let j = rng.integer(0, i);
        names.swap(i, j);
    }
    for name in names {
        let source = asset(name.name())?;
        let hanger_drop = if support == Support::Hanger {
            0.11
        } else if name == GarmentName::HangingBedsheet {
            0.014
        } else {
            0.
        };
        let scale = rng
            .float(0.76, 1.02)
            .min(room.width / source.width)
            .min((room.drop - hanger_drop - 0.015) / source.drop);
        if scale
            < if name == GarmentName::HangingBedsheet {
                0.52
            } else {
                0.65
            }
        {
            continue;
        }
        return Ok(Some(Garment {
            asset: name,
            width: source.width * scale,
            drop: source.drop * scale + hanger_drop + 0.015,
            scale,
            support,
            tint: srgb(rng.pick(&DYES)),
        }));
    }
    Ok(None)
}
/// Hanger normals use inverse-transpose shear; line anchors follow slope and remain fixed under sway.
pub fn hang(
    drawing: &mut Fixture<'_, '_>,
    garment: &Garment,
    left: V3,
    right: V3,
    sway: f64,
    textured: bool,
) -> Result<(), String> {
    let source = asset(garment.asset.name())?;
    let hanger = garment.support == Support::Hanger;
    let drop = if hanger { 0.11 } else { 0. };
    let lift = if garment.asset == GarmentName::HangingBedsheet {
        -0.014
    } else {
        0.
    };
    let measured_drop = source.drop * garment.scale + drop - lift + 0.015;
    if !point(left)
        || !point(right)
        || !sway.is_finite()
        || sway.abs() > 10.
        || !garment.scale.is_finite()
        || !(0.001..=100.).contains(&garment.scale)
        || !garment.width.is_finite()
        || (garment.width - source.width * garment.scale).abs() > 1e-9
        || !garment.drop.is_finite()
        || (garment.drop - measured_drop).abs() > 1e-9
        || (!drawing.mesh.surveying()
            && garment
                .tint
                .iter()
                .any(|v| !v.is_finite() || !(0. ..=4.).contains(v)))
    {
        return Err(
            "Mesh garment requires a finite fit, matching source dimensions and bounded support."
                .into(),
        );
    }
    let run = hypot(right[0] - left[0], right[1] - left[1]);
    if run < 1e-6 {
        return Ok(());
    }
    let along = [(right[0] - left[0]) / run, (right[1] - left[1]) / run, 0.];
    let outward = [-along[1], along[0], 0.];
    let center = std::array::from_fn(|i| (left[i] + right[i]) / 2.);
    let mut frame = Fixture {
        pen: drawing.pen.facing(center, along, outward)?,
        mesh: drawing.mesh,
        repeats: drawing.repeats,
    };
    let slope = if hanger {
        0.
    } else {
        (right[2] - left[2]) / run
    };
    let shear = sway / garment.drop.max(0.01);
    let place = |p: V3| {
        [
            p[0] * garment.scale,
            (p[1] - shear * p[2]) * garment.scale,
            (p[2] + slope * p[0]) * garment.scale - drop + lift,
        ]
    };
    for face in &source.faces {
        let points: Vec<_> = face.iter().map(|v| place([v[0], v[1], v[2]])).collect();
        let normals: Vec<_> = face
            .iter()
            .map(|v| {
                let up = v[5] + shear * v[4];
                let n = [v[3] - slope * up, v[4], up];
                let size = length(n);
                n.map(|v| v / size)
            })
            .collect();
        emit(
            &mut frame,
            "balcony-cloth",
            face,
            &points,
            &normals,
            garment.tint,
            textured,
        )?;
    }
    let anchors = source
        .anchors
        .ok_or("Garment source lacks suspension anchors.")?
        .map(place);
    if hanger {
        let neck = [0., 0., -0.045];
        let tint = [0.38, 0.40, 0.38];
        frame.tube(
            "paint",
            &[anchors[0], neck, anchors[1], anchors[0]],
            0.003,
            tint,
            5,
        )?;
        let mut hook = vec![neck, [0., 0., -0.018]];
        for i in 0..=8 {
            let angle = -std::f64::consts::PI / 2. + i as f64 / 8. * std::f64::consts::PI * 1.7;
            hook.push([0.018 * cos(angle), 0., 0.018 * sin(angle)]);
        }
        frame.tube("paint", &hook, 0.003, tint, 5)?;
    } else {
        for at in anchors {
            frame.bar(
                "paint",
                [at[0], at[1], at[2] - 0.025],
                [at[0], at[1], at[2] + 0.025],
                0.012,
                [0.48, 0.34, 0.20],
            )?;
        }
    }
    Ok(())
}
