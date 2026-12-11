//! The Kowloon fixtures as ItemSpec native generators, so item definitions can place and
//! compose them. Each generator draws the same fixture code the facades use, unweathered,
//! into a render mesh, and hands it over as ItemSpec meshes: one per material slot.
//!
//! Item coordinates follow ItemSpec's panel convention: X runs right as seen from the
//! front, Z up, and the front faces -Y (the wall plane is y = 0, the fixture stands at
//! y < 0). Kowloon's facade frame (X right, Y outward) is mapped onto it by a reflection of
//! Y, which the fixture pens already support. Roof and shop pieces are drawn in Kowloon's
//! roof and room frames, which are not reflected: their street or room side already faces
//! -Y.
//!
//! Fixtures that always route metal through Kowloon's weathering receivers are drawn with
//! zero raster density; their receivers are never baked here, so the paint each receiver
//! recorded is restored onto its vertex colors instead.
//!
//! Every generator reads its parameters by name with a default and refuses unknown ones.
//! Colors are `#rrggbb` sRGB text; lengths are meters; angles are radians. A `seed` (text
//! or number) selects the per-instance variety of seeded fixtures.
use super::{
    bake_jobs, balconies, balcony_props, doors, facade_details,
    fixture::Fixture,
    graphics_detail, ground, household,
    kit::Kit,
    laundry,
    massing::Rect,
    mesh::{Mesh, Mode},
    pen::Pen,
    pipes, shutters, signs, tarps, variants, weathered, windows,
};
use crate::itemspec::definition::{
    Feature, ItemMesh, NativeGenerators, NativeOutput, NativePrototype, Values,
};
use crate::itemspec::native::Arguments;
use crate::materialspec::finishes::metal::Binding;
use crate::materialspec::finishes::timber;
use std::{collections::BTreeMap, sync::Arc};
use superspec_geometry::{Matrix, V3};
use superspec_graphics::{
    GraphicsDetail, detail::PARAMETER as DETAIL_PARAMETER, detail::parse as parse_detail,
};
use superspec_types::color::srgb;
use superspec_types::rng::SeededRng;

mod bulkhead;
mod meshes;
pub use meshes::meshes;
mod cabinet;
mod cloth;
mod drain;
pub(crate) mod duct_register;
mod extraction_grille;
mod hardware;
pub(super) mod maintenance_surface;
mod party;
mod passage_lamp;
mod passage_stencil;
mod procedural_wall;
mod prototypes;
mod roof_details;
mod roof_fixtures;
mod shop_fixtures;
mod signage;
mod street;
mod threshold;
pub(super) mod weeds;

use self::roof_fixtures::{aerial, rooftop_deck, rooftop_shack, stair_hut, water_tank};
use self::shop_fixtures::{
    bottle_crate, calendar, ceiling_fan, counter, counter_scale, crate_box, grocer_prop,
    hanging_scale, pendant_lamp, price_card, shelving, stool, tube_light, twin_strip_housing,
    wall_clock,
};
use self::signage::{blade_sign, board_sign, hung_sign, sign};

/// Bumped whenever a generator's output changes for the same parameters.
const VERSION: &str = "15";
/// Most triangles one native fixture may draw.
const MAXIMUM_TRIANGLES: usize = 200_000;
/// The default `weight` of a fixture's small hardware (clips, straps, brackets, bolts, lines):
/// 1 draws it at its own size, a hairline from across the street; 2 is the weight of a drawing.
const BOLD: f64 = 2.;

/// The pen every wall-mounted native fixture draws with: Kowloon's facade frame reflected
/// onto item axes.
pub fn pen(part: &str) -> Result<Pen, String> {
    Pen::new(
        Matrix([[1., 0., 0.], [0., -1., 0.], [0., 0., 1.], [0.; 3]]),
        part,
    )
}
/// The unreflected pen of roof and shop pieces, moved by `offset`.
pub fn room_pen(part: &str, offset: V3) -> Result<Pen, String> {
    Pen::new(Matrix::default(), part)?.moved(offset)
}

/// How many shapes the part type of the native generator running on this thread may draw.
pub(super) fn variant_budget() -> variants::Budget {
    variants::requested(graphics_detail::requested())
}

/// The stream that shapes a fixture of the `part` type whose own stream is `key`: under a
/// budget, the stream of the catalogue entry the fixture's seed picks, so every fixture of
/// that entry given the same parameters is the same geometry; with no catalogue, its own.
/// For a fixture whose colours are parameters, not draws.
pub(super) fn shape_stream(part: &str, key: &str) -> SeededRng {
    match variant_budget().pick(&mut SeededRng::from_text(key)) {
        Some(entry) => variants::stream(part, entry),
        None => SeededRng::from_text(key),
    }
}

/// Draws into a fresh render mesh and converts it.
pub fn draw(
    cancelled: &dyn Fn() -> bool,
    paint: impl FnOnce(&mut Mesh<'_>) -> Result<(), String>,
) -> Result<NativeOutput, String> {
    let mut mesh = Mesh::new(Mode::Render, MAXIMUM_TRIANGLES, cancelled)?;
    mesh.set_graphics_detail(graphics_detail::requested());
    paint(&mut mesh)?;
    unbaked_paint(&mut mesh);
    Ok(NativeOutput {
        meshes: meshes(&mesh)?,
        attachments: vec![],
    })
}

/// Weathering receivers draw white and leave their paint to a bake. Nothing is baked
/// for an item, so each receiver's recorded paint tints its (shaded) vertex colors.
fn unbaked_paint(mesh: &mut Mesh<'_>) {
    let ranges: Vec<(usize, usize, V3)> = mesh
        .weathering
        .receivers
        .iter()
        .filter_map(|receiver| match receiver {
            weathered::Pending::Component(r) => {
                Some((r.first_triangle, r.triangle_count, r.settings.paint))
            }
            weathered::Pending::Prepared(r) => {
                Some((r.first_triangle, r.triangle_count, r.settings.paint))
            }
            // A painted leaf (a seeded door's) is a surface receiver with its paint in the job.
            weathered::Pending::Surface {
                first, count, job, ..
            } => match &job.recipe {
                bake_jobs::Recipe::Paint(recipe) => Some((*first, *count, recipe.finish.paint)),
                _ => None,
            },
        })
        .collect();
    let mut painted = vec![false; mesh.vertices.len()];
    for (first, count, paint) in ranges {
        for corner in first * 3..(first + count) * 3 {
            let Some(&index) = mesh.indices.get(corner) else {
                break;
            };
            let index = index as usize;
            if index < painted.len() && !std::mem::replace(&mut painted[index], true) {
                let color = &mut mesh.vertices[index].color;
                *color = std::array::from_fn(|k| color[k] * paint[k]);
            }
        }
    }
}

/// A fixture scope on `mesh` with unit texture repeats.
pub fn fixture<'m, 'c>(mesh: &'m mut Mesh<'c>, part: &str) -> Result<Fixture<'m, 'c>, String> {
    on(mesh, pen(part)?)
}
/// A fixture scope on `mesh` drawn with `pen`, with unit texture repeats.
pub fn on<'m, 'c>(mesh: &'m mut Mesh<'c>, pen: Pen) -> Result<Fixture<'m, 'c>, String> {
    Ok(Fixture {
        pen,
        mesh,
        repeats: &|_| 1.,
    })
}

/// Unbaked weathering settings bound to the plain `metal`, `sheet` and `paint` slots.
/// Fixtures that refuse zero raster density get `density` 64; nothing is baked either way.
pub fn weathering(seed: &str, density: f64) -> weathered::Settings {
    weathered::Settings {
        seed: seed.into(),
        wear: 0.25,
        grime: 0.6,
        rust: 0.4,
        texture_density: density,
        metal: binding("metal"),
        sheet: binding("sheet"),
        paint: binding("paint"),
    }
}
fn binding(material: &str) -> Binding {
    Binding {
        material: material.into(),
        repeat: 1.,
    }
}
/// The procedural kit of fixtures that draw by named streams: unbaked, lettered, shipped
/// timber, seeded by `seed`. `density` is the (never baked) raster density, as in
/// [`weathering`].
pub fn kit(seed: &str, detail: u8, density: f64) -> Result<Kit, String> {
    Kit::new(
        signs::panel::Settings {
            weathering: weathering(seed, density),
            timber: timber::Settings::default(),
            lettering: true,
        },
        detail,
    )
}

type Generate = fn(&str, &Values, &dyn Fn() -> bool) -> Result<NativeOutput, String>;

/// The registry: every Kowloon fixture offered to item definitions, by name.
pub struct Natives {
    generators: BTreeMap<&'static str, Generate>,
}

/// `kowloon/aircon`: a window air conditioner on its wall bracket, one of four seeded
/// models. Anchor: bottom-centre of the casing on the wall plane; brackets and drain hang
/// below z = 0. Parameters: `drop` (m of room below the casing for its supports and drain,
/// 0.7), `plates` (bolted wall plates under the bracket arms and bolts through them, false),
/// `louvred` (the outward face always the louvred grille, false), `weight` (how heavy the
/// bracket arms, plates, bolts, drain hose and guard wires are drawn: 1 their own size, 2
/// the weight of a drawing; 1–3, 2), `seed`.
fn aircon(
    name: &str,
    values: &Values,
    cancelled: &dyn Fn() -> bool,
) -> Result<NativeOutput, String> {
    let mut arguments = Arguments::new(name, values);
    let drop = arguments.number("drop", 0.7)?;
    let options = super::aircon::Options {
        plates: arguments.boolean("plates", false)?,
        louvred: arguments.boolean("louvred", false)?,
        weight: arguments.bounded("weight", BOLD, 1. ..=3.)?,
        variants: variant_budget(),
        entry: None,
    };
    let mut rng = arguments.rng()?;
    arguments.finish()?;
    draw(cancelled, |mesh| {
        super::aircon::air_conditioner_with(
            &mut fixture(mesh, "window-unit")?,
            0.,
            0.,
            drop,
            &mut rng,
            None,
            options,
        )
        .map(|_| ())
    })
}

/// `kowloon/condenser`: a split-system condenser on wall brackets. Anchor: bottom-centre
/// on the wall plane. Parameters: `width` (m, 0.95), `height` (m, 0.6), `plates` (bolted
/// wall plates under the bracket arms and bolts through them, false), `weight` (as
/// `kowloon/aircon`; it also sizes the line set at the unit's side), `seed`.
fn condenser(
    name: &str,
    values: &Values,
    cancelled: &dyn Fn() -> bool,
) -> Result<NativeOutput, String> {
    let mut arguments = Arguments::new(name, values);
    let width = arguments.number("width", 0.95)?;
    let height = arguments.number("height", 0.6)?;
    let options = super::aircon::Options {
        plates: arguments.boolean("plates", false)?,
        louvred: false,
        weight: arguments.bounded("weight", BOLD, 1. ..=3.)?,
        variants: variant_budget(),
        entry: None,
    };
    let mut rng = arguments.rng()?;
    arguments.finish()?;
    draw(cancelled, |mesh| {
        super::aircon::condenser_with(
            &mut fixture(mesh, "condenser")?,
            [-width / 2., width / 2., 0., height],
            &mut rng,
            None,
            options,
        )
        .map(|_| ())
    })
}

/// `kowloon/window`: a complete window in a wall opening, with sashes, sill, optional hood
/// and the room behind the glass. Anchor: bottom-centre of the opening on the wall plane;
/// the frame spans x in [-width/2, width/2] and z in [0, height], the recess and interior lie
/// behind the wall (+Y), and the hood and opened sashes project toward -Y.
/// Parameters: `kind` (`casement` | `slider` | `timber` | `louver`, `casement`), `width`
/// (m, 1.2), `height` (m, 1.4), `frame` (#2f4f43), `trim` (#e6e2d6), `curtain` (#e8e0c8),
/// `reach` (m of clear space in front, which admits the hood at 0.3 and open sashes at
/// 0.6 + recess, 1.0), `recess` (m, 0.3), `hood` (true), `lit` (false), `boarded` (false),
/// `fixed` (never opened, false), `transom` (optional fraction of the height),
/// `textured` (shop-timber atlas on timber windows, true), `seed` (open sashes, curtains).
fn window(
    name: &str,
    values: &Values,
    cancelled: &dyn Fn() -> bool,
) -> Result<NativeOutput, String> {
    let mut a = Arguments::new(name, values);
    let kind = a.choice(
        "kind",
        "casement",
        &["casement", "slider", "timber", "louver"],
    )?;
    let width = a.number("width", 1.2)?;
    let height = a.number("height", 1.4)?;
    let look = windows::Look {
        weathering: None,
        kind,
        frame: a.color("frame", "#2f4f43")?,
        trim: a.color("trim", "#e6e2d6")?,
        curtain: a.color("curtain", "#e8e0c8")?,
        reach: a.number("reach", 1.)?,
        hood: a.boolean("hood", true)?,
        lit: a.boolean("lit", false)?,
        boarded: a.boolean("boarded", false)?,
        fixed: a.boolean("fixed", false)?,
        recess: a.number("recess", 0.3)?,
        transom_ratio: a.optional_number("transom")?,
        lower_pane_bars: None,
        timber_textured: a.boolean("textured", true)?,
    };
    // `bars`: glazing bars across each lower light (0–6; default one, two on timber).
    // `glazing`: false leaves the panes out, so the sashes, curtains and room show in depth.
    let bars = a.integer("bars", 99, 0..=99)?;
    let glazing = a.boolean("glazing", true)?;
    let look = windows::Look {
        lower_pane_bars: (bars <= 6)
            .then(|| (1..=bars).map(|i| i as f64 / (bars + 1) as f64).collect()),
        ..look
    };
    if bars > 6 && bars != 99 {
        return Err(format!("{name}: bars must be a whole number in 0..6."));
    }
    // `storage`: the share (0–1, 0) of the opening's width stacked with cartons behind the
    // glass, as a storeroom's window shows; they stand in the recess, seeded apart from the rest.
    // Such a window's panes are left out as with `glazing` false: the glass is a painted
    // surface that shows nothing behind it.
    let storage = a.bounded("storage", 0., 0. ..=1.)?;
    // What a plan fixes of the sashes: `openChance` (how many lights stand open: a count plus
    // the chance of one more; unset, one light three times in ten), `lightWidth` (m a casement's
    // lights aim at, 0.5), `midRail` (a heavy rail halfway up the lower lights, false), `louvre`
    // (`none` | `left` | `right`: that top light is glass slats, `none`), `handles` (lever
    // handles on closed lights, false) and `glow` (the tint of a `lit` room's back panel, which
    // is then drawn in the `tube-light` slot, the lit lamps' own, instead of `interior-lit`;
    // its panes are left out so the room shows).
    let glow = match a.optional_text("glow")? {
        Some(_) => Some(a.color("glow", "#ffe7ad")?),
        None => None,
    };
    let options = windows::Options {
        open: match a.optional_number("openChance")? {
            Some(share) if !(0. ..=16.).contains(&share) => {
                return Err(format!("{name}: openChance must lie in 0..16."));
            }
            share => share,
        },
        light_width: match a.optional_number("lightWidth")? {
            Some(width) if !(0.15..=10.).contains(&width) => {
                return Err(format!("{name}: lightWidth must lie in 0.15..10."));
            }
            width => width,
        },
        mid_rail: a.boolean("midRail", false)?,
        louvre: match a.text("louvre", "none")?.as_str() {
            "none" => None,
            "left" => Some(windows::Louvre::Left),
            "right" => Some(windows::Louvre::Right),
            _ => return Err(format!("{name}: louvre must be one of none, left, right.")),
        },
        handles: a.boolean("handles", false)?,
        glow,
        glow_slot: glow.map(|_| "tube-light"),
        // `room`: m deep (0.5–6) a `lit` window's room reaches behind its recess, drawn in
        // depth instead of the flat back panel: walls, ceiling and floor in `room-lit`, tinted
        // by `glow`; a tube fixture on the ceiling in `tube-light`; a cupboard and curtains or a
        // blind as plain silhouettes in `stock` (0: none, the flat panel; an unlit window
        // ignores it).
        room: match a.bounded("room", 0., 0. ..=6.)? {
            depth if depth <= 0. => None,
            depth if depth < 0.5 => {
                return Err(format!("{name}: room must be 0 or lie in 0.5..6."));
            }
            depth => Some(depth),
        },
        // Drawn a little bolder than the facades' own windows, to read as drawn lines from
        // across the street: `frameWidth` (m of perimeter frame, 0.03–0.15, 0.04), `mullion`
        // (m, 0.02–0.12, 0.036), `glazingBar` (m, 0.012–0.08, 0.025) and `handle` (m, the
        // radius of a lever handle's rod, 0.003–0.03, 0.009).
        weight: Some(windows::Weight {
            frame: a.bounded("frameWidth", 0.04, 0.03..=0.15)?,
            mullion: a.bounded("mullion", 0.036, 0.02..=0.12)?,
            bar: a.bounded("glazingBar", 0.025, 0.012..=0.08)?,
            handle: a.bounded("handle", 0.009, 0.003..=0.03)?,
        }),
    };
    let glowing = look.lit && (glow.is_some() || options.room.is_some());
    let key = a.seed()?;
    // The sashes that stand open, the curtains, the lit room and the cartons are the shape
    // of a catalogue entry; a window's colours are its parameters.
    let mut rng = shape_stream("window", &key);
    let mut stored = match variant_budget().pick(&mut SeededRng::from_text(&key)) {
        Some(entry) => variants::stream("window-storage", entry),
        None => SeededRng::from_text(&format!("{key}/storage")),
    };
    a.finish()?;
    let recess = look.recess;
    let mut output = draw(cancelled, |mesh| {
        windows::window_with(
            &mut fixture(mesh, "window")?,
            [-width / 2., 0., width, height],
            &look,
            &options,
            &mut rng,
        )?;
        if storage > 0. && recess >= 0.15 && !look.boarded {
            let d = &mut fixture(mesh, "window")?;
            let rng = &mut stored;
            let (back, front) = (-recess + 0.008, -0.075);
            let mut x = -width / 2. + 0.05;
            while x < width / 2. - 0.3 {
                d.mesh.spend_work(1)?;
                let carton = rng.float(0.3, 0.46).min(width / 2. - 0.05 - x);
                let stacked = rng.chance(storage);
                // Low stacks, under half the opening: the room's dark shows over them.
                let top = 0.05 + (height - 0.15) * rng.float(0.1, 0.45);
                let mut z = 0.05;
                while stacked && z < top {
                    let high = rng.float(0.24, 0.36).min(height - 0.06 - z);
                    // Card in the shade of the room, duller than cartons in the open.
                    let card =
                        crate::materialspec::color::shade(srgb("#8a7a60"), rng.float(0.3, 0.55));
                    let inset = rng.float(0., 0.03);
                    // In the goods' own `stock` slot: plain card, not the frame's paint.
                    d.cuboid(
                        "stock",
                        [x + inset, back, z],
                        [x + inset + carton - 0.02, front, z + high - 0.006],
                        card,
                        "",
                    )?;
                    d.cuboid(
                        "stock",
                        [x + inset + carton * 0.42, front, z],
                        [x + inset + carton * 0.54, front + 0.002, z + high - 0.006],
                        crate::materialspec::color::shade(card, 0.75),
                        "",
                    )?;
                    z += high;
                }
                x += carton + rng.float(0., 0.06);
            }
        }
        Ok(())
    })?;
    if !glazing || storage > 0. || glowing {
        output.meshes.retain(|mesh| mesh.material_slot != "glass");
    }
    Ok(output)
}

/// `kowloon/security-bars`: a welded security grille over an opening. Anchor: bottom-centre
/// of the guarded opening on the wall plane. Parameters: `pattern` (`bars` | `grid` |
/// `diamond`, `bars`), `width` (m, 1.2), `height` (m, 1.4), `color` (#2a2c2e), `share` (the
/// part of the height it covers, from the top: 0.5 guards the upper half; 0.1–1, 1). Few
/// bold bars, to read from across the street: `bar` (m, infill bars, 0.004–0.1, 0.02),
/// `border` (m, 0.004–0.1, 0.03) and `spacing` (how many times the facades' own 0.13 m
/// (bars), 0.2 m (grid) or 0.24 m (diamond) the bars stand apart, 0.5–4, 1.6).
fn security_bars(
    name: &str,
    values: &Values,
    cancelled: &dyn Fn() -> bool,
) -> Result<NativeOutput, String> {
    let mut a = Arguments::new(name, values);
    let pattern = a.choice("pattern", "bars", &["bars", "grid", "diamond"])?;
    let width = a.number("width", 1.2)?;
    let height = a.number("height", 1.4)?;
    let color = a.color("color", "#2a2c2e")?;
    let share = a.bounded("share", 1., 0.1..=1.)?;
    let bar = a.bounded("bar", 0.02, 0.004..=0.1)?;
    let gauge = windows::Gauge {
        bar,
        rail: (bar + 0.002).min(0.1),
        border: a.bounded("border", 0.03, 0.004..=0.1)?,
        spacing: a.bounded("spacing", 1.6, 0.5..=4.)?,
    };
    a.finish()?;
    draw(cancelled, |mesh| {
        // Bars two centimetres thick over an opening: level 2 leaves the window clear.
        if mesh.graphics_detail() == GraphicsDetail::VeryLow {
            return Ok(());
        }
        windows::security_bars_gauged(
            &mut fixture(mesh, "security-bars")?,
            if share < 1. {
                [-width / 2., height * (1. - share), width, height * share]
            } else {
                [-width / 2., 0., width, height]
            },
            pattern,
            color,
            None,
            gauge,
        )
    })
}

/// Facade detail settings for a lone vent or outlet: detail bolts, concrete trim.
fn details(name: &str, detail: usize) -> facade_details::Settings {
    facade_details::Settings {
        weathering: weathering(name, 64.),
        concrete: binding("concrete"),
        detail,
        trim: [0.8, 0.77, 0.65],
    }
}

/// `kowloon/wall-vent`: a louvered metal wall vent. Anchor: bottom-centre on the wall
/// plane. Parameters: `width` (m, 0.38), `height` (m, 0.23), `detail` (0–2; corner bolts
/// from 1, 1).
fn wall_vent(
    name: &str,
    values: &Values,
    cancelled: &dyn Fn() -> bool,
) -> Result<NativeOutput, String> {
    let mut a = Arguments::new(name, values);
    let width = a.number("width", 0.38)?;
    let height = a.number("height", 0.23)?;
    let detail = a.integer("detail", 1, 0..=2)?;
    a.finish()?;
    let plan = facade_details::Plan {
        bands: vec![],
        vents: vec![Rect {
            u0: -width / 2.,
            u1: width / 2.,
            v0: 0.,
            v1: height,
        }],
        outlets: vec![],
        ledges: vec![],
    };
    draw(cancelled, |mesh| {
        facade_details::draw(
            &mut fixture(mesh, "wall-vent")?,
            &plan,
            &details(name, detail),
            "wall-vent",
            &|_| Ok([None; 2]),
        )
    })
}

/// `kowloon/roof-outlet`: a parapet rainwater outlet with its lipped spout. Anchor:
/// bottom-centre of the opening on the wall plane. Parameters: `width` (m, 0.28), `height`
/// (m, 0.215).
fn roof_outlet(
    name: &str,
    values: &Values,
    cancelled: &dyn Fn() -> bool,
) -> Result<NativeOutput, String> {
    let mut a = Arguments::new(name, values);
    let width = a.number("width", 0.28)?;
    let height = a.number("height", 0.215)?;
    a.finish()?;
    let plan = facade_details::Plan {
        bands: vec![],
        vents: vec![],
        outlets: vec![Rect {
            u0: -width / 2.,
            u1: width / 2.,
            v0: 0.,
            v1: height,
        }],
        ledges: vec![],
    };
    draw(cancelled, |mesh| {
        facade_details::draw(
            &mut fixture(mesh, "roof-outlet")?,
            &plan,
            &details(name, 1),
            "roof-outlet",
            &|_| Ok([None; 2]),
        )
    })
}

/// `kowloon/riser-duct`: the industrial sheet-steel riser duct with its offset flanges,
/// brackets and access hatch, in the `vent-metal` and `vent-edge` slots. Anchor:
/// bottom-centre on the wall plane; the duct is 0.78 m wide and stands about 1 m out.
/// Parameters: `height` (m from the lower to the upper wall connection, 3–20, 4.8) and
/// `standoff` (m from the wall to the body's back, 0.04–0.32; absent, the body stands 0.32 m
/// off in its diagonal cradle; given, it stands on angle-iron brackets every 1.4 m at most,
/// bolted to wall plates, and its connections pass through bolted wall plates).
fn riser_duct(
    name: &str,
    values: &Values,
    cancelled: &dyn Fn() -> bool,
) -> Result<NativeOutput, String> {
    let (height, standoff) = riser_duct_options(name, values)?;
    draw(cancelled, |mesh| {
        super::facade::services::draw_standing_duct(
            &mut fixture(mesh, "riser-duct")?,
            0.,
            0.,
            height,
            standoff,
        )
    })
}

fn riser_duct_options(name: &str, values: &Values) -> Result<(f64, Option<f64>), String> {
    let mut a = Arguments::new(name, values);
    let height = a.bounded("height", 4.8, 3. ..=20.)?;
    let standoff = a.optional_number("standoff")?;
    if standoff.is_some_and(|gap| !(0.04..=0.32).contains(&gap)) {
        return Err(format!("{name}: standoff must lie in 0.04..0.32."));
    }
    a.finish()?;
    Ok((height, standoff))
}

/// What `kowloon/riser-duct` leaves on its wall, on the wall plane (`y` 0) for the wall's
/// materials within 1 m: `fixture` up its middle, `fixing` across each bracket plate and each
/// wall connection, and `rust` and `drip` zones below them.
fn riser_duct_features(name: &str, values: &Values) -> Vec<Feature> {
    use crate::itemspec::definition::Reach;
    use crate::materialspec::program::{ZONE_DEPTH, Zone, zone_id};
    let Ok((height, standoff)) = riser_duct_options(name, values) else {
        return vec![];
    };
    let fixings = super::facade::services::duct_fixings(0., 0., height, standoff);
    let mut features = vec![];
    let mut edge = |name: &str, [u0, v0]: [f64; 2], [u1, v1]: [f64; 2], zone: Option<f64>| {
        features.push(Feature {
            name: name.into(),
            part: String::new(),
            source: None,
            face: "front".into(),
            points: vec![[u0, 0., v0], [u1, 0., v1]],
            closed: false,
            normal: [0., -1., 0.],
            width: 0.,
            reach: Reach::Item,
            within: 1.,
            zone: zone.map(|length| Zone {
                down: [0., 0., -1.],
                length,
                depth: ZONE_DEPTH,
                u0: 0.,
                id: zone_id(&[0f64.to_bits()]),
                scale: 1.,
                stops: vec![],
                holes: vec![],
            }),
        });
    };
    edge("fixture", [0., 0.], [0., height], None);
    for [u0, v0, u1, v1] in fixings.brackets {
        let (u, v) = ((u0 + u1) / 2., (v0 + v1) / 2.);
        edge("fixing", [u0, v], [u1, v], None);
        edge("rust", [u - 0.03, v0], [u + 0.03, v0], Some(0.55));
    }
    for [u0, v0, u1, v1] in fixings.connections {
        edge("fixing", [u0, v0], [u1, v0], None);
        edge("fixing", [u0, v1], [u1, v1], None);
        edge("rust", [-0.25, v0], [0.25, v0], Some(0.7));
        edge("drip", [u0, v0], [u1, v0], Some(1.));
    }
    features
}

/// Unweathered pipe options shared by the pipe generators.
fn pipe_options(a: &mut Arguments<'_>) -> Result<(f64, f64, pipes::PipeSystem), String> {
    let radius = a.number("radius", 0.05)?;
    let standoff = a.number("standoff", 0.03)?;
    let system = pipes::PipeSystem::new(pipes::Options {
        radius,
        color: a.color("color", "#3a3c3a")?,
        sides: a.integer("sides", 16, 8..=64)?,
        variant: "pipe-standard".into(),
        weathering: None,
    })?
    // `weight`: how heavy the straps, sockets and their bolts are drawn (1–3, 2).
    .weighted(a.bounded("weight", BOLD, 1. ..=3.)?)?;
    Ok((radius, standoff, system))
}

/// `kowloon/downpipe`: a vertical drainpipe with socketed couplings and wall straps.
/// Anchor: the foot of the pipe, at x = 0 on the wall plane; the pipe axis stands
/// `radius + standoff` in front of the wall. Parameters: `height` (m, 3), `radius` (m,
/// 0.05), `standoff` (m of gap to the wall, 0.03), `color` (#3a3c3a), `sides` (8–64, 16),
/// `straps` (wall straps every 1.5 m, true; `clips` replace them), `weight` (how heavy the
/// straps, sockets and bolts are drawn: 1 their own size, 2 the weight of a drawing; 1–3, 2).
fn downpipe(
    name: &str,
    values: &Values,
    cancelled: &dyn Fn() -> bool,
) -> Result<NativeOutput, String> {
    let mut a = Arguments::new(name, values);
    let height = a.number("height", 3.)?;
    let (radius, standoff, system) = pipe_options(&mut a)?;
    let straps = a.boolean("straps", true)?;
    // `hopper`: a rainwater hopper box at the head of the pipe.
    let hopper = a.boolean("hopper", false)?;
    // `clips`: m between two-eared saddle clips bolted to the wall (0–10, 0: none).
    let clips = a.bounded("clips", 0., 0. ..=10.)?;
    let color = a.color("color", "#3a3c3a")?;
    a.finish()?;
    let y = radius + standoff;
    draw(cancelled, |mesh| {
        let d = &mut fixture(mesh, "downpipe")?;
        let clipped = clips >= 0.2 && height > 0.6;
        // Clips hold the pipe in place of straps: both together crowd it.
        system.run(
            d,
            &[[0., y, height], [0., y, 0.]],
            (straps && !clipped).then_some(0.),
        )?;
        if clipped {
            let count = ((height - 0.5) / clips).floor() as usize;
            for k in 0..=count {
                hardware::pipe_clip(
                    d,
                    [0., y, 0.35 + k as f64 * clips],
                    radius,
                    crate::materialspec::color::shade(color, 0.72),
                )?;
            }
        }
        if hopper {
            let (half, deep) = (radius * 2.6, radius * 4.4);
            d.cuboid(
                "paint",
                [-half, 0.005, height - 0.02],
                [half, deep, height + radius * 4.],
                color,
                "b",
            )?;
            d.cuboid(
                "paint",
                [-half - 0.02, 0., height + radius * 4.],
                [half + 0.02, deep + 0.02, height + radius * 4. + 0.035],
                color,
                "b",
            )?;
        }
        Ok(())
    })
}

/// `kowloon/pipe-elbow`: an L-shaped wall pipe run that rises and then turns along the
/// wall through a socketed elbow. Anchor: the foot of the rise, at x = 0 on the wall plane.
/// Parameters: `rise` (m, 1.5), `run` (m along X after the elbow, negative runs left, 1),
/// `radius` (m, 0.05), `standoff` (m, 0.03), `color` (#3a3c3a), `sides` (8–64, 16),
/// `straps` (true), `weight` (as `kowloon/downpipe`).
fn pipe_elbow(
    name: &str,
    values: &Values,
    cancelled: &dyn Fn() -> bool,
) -> Result<NativeOutput, String> {
    let mut a = Arguments::new(name, values);
    let rise = a.number("rise", 1.5)?;
    let run = a.number("run", 1.)?;
    let (radius, standoff, system) = pipe_options(&mut a)?;
    let straps = a.boolean("straps", true)?;
    a.finish()?;
    let y = radius + standoff;
    draw(cancelled, |mesh| {
        system.run(
            &mut fixture(mesh, "pipe-elbow")?,
            &[[0., y, 0.], [0., y, rise], [run, y, rise]],
            straps.then_some(0.),
        )
    })
}

/// `kowloon/balcony`: a cantilevered concrete balcony slab with an open-backed parapet.
/// Anchor: the centre of the slab's back edge on the wall plane, at the slab's top (z = 0).
/// Parameters: `width` (m along the wall, 2.4), `depth` (m out from the wall, 1.1), `splay`
/// (m each front corner widens sideways, 0), `thickness` (m of slab, 0.12), `parapet`
/// (true), `parapet_height` (m, 0.85), `color` (#d6e4d4), `trim` (cap, #e6e2d6), `chamfer`
/// (m off the slab's open lower arrises, 0.02).
fn balcony(
    name: &str,
    values: &Values,
    cancelled: &dyn Fn() -> bool,
) -> Result<NativeOutput, String> {
    let mut a = Arguments::new(name, values);
    let width = a.number("width", 2.4)?;
    let depth = a.number("depth", 1.1)?;
    let splay = a.number("splay", 0.)?;
    let thickness = a.number("thickness", 0.12)?;
    let parapet = a.boolean("parapet", true)?;
    // `steel`: the reference shop house's railing (three green rails on posts, a low concrete
    // upstand) in place of the solid parapet.
    let rail = a.text("rail", "parapet")?;
    if !["parapet", "steel"].contains(&rail.as_str()) {
        return Err(format!("{name}: rail must be one of parapet, steel."));
    }
    let steel = a.color("rail_color", "#3f554b")?;
    let height = a.number("parapet_height", 0.85)?;
    let color = a.color("color", "#d6e4d4")?;
    let trim = a.color("trim", "#e6e2d6")?;
    // `brackets`: m between the triangular concrete brackets under the slab at most; 0 for none.
    let brackets = a.bounded("brackets", 0., 0. ..=20.)?;
    // Reuse these supports on verandahs whose slabs and rails span a curved corner.
    let supports_only = a.boolean("supportsOnly", false)?;
    // `upstand`: m of concrete upstand under a steel rail.
    let upstand = a.bounded("upstand", 0.3, 0.05..=0.55)?;
    // `chamfer`: m the slab's three open lower arrises are cut back (0–0.05, 0.02).
    let chamfer = a.bounded("chamfer", 0.02, 0. ..=0.05)?;
    a.finish()?;
    let outline = [
        [-width / 2., 0., 0.],
        [width / 2., 0., 0.],
        [width / 2. + splay, depth, 0.],
        [-width / 2. - splay, depth, 0.],
    ];
    let settings = balconies::Settings {
        weathering: weathering(name, 64.),
        wall: binding("wall"),
        concrete: binding("concrete"),
    };
    draw(cancelled, |mesh| {
        let d = &mut fixture(mesh, "balcony")?;
        if supports_only {
            return street::brackets(d, width, depth, thickness, brackets.max(0.25), color);
        }
        if chamfer > 0. && chamfer < thickness / 2. && chamfer < width.min(depth) / 4. {
            chamfered_slab(d, &outline, thickness, chamfer, color)?;
        } else {
            balconies::slab(d, &outline, -thickness, 0., color, "concrete")?;
        }
        if brackets > 0. {
            street::brackets(d, width, depth, thickness, brackets, color)?;
        }
        if parapet && rail == "steel" {
            steel_rail(d, mesh_weathering(name), &outline, steel, trim, upstand)?;
        } else if parapet {
            balconies::parapet(d, &outline, height, color, trim, &settings, "balcony")?;
        }
        Ok(())
    })
}

/// A balcony slab from z = -`thickness` to 0 over a counterclockwise outline (back left, back
/// right, front right, front left) whose three open lower arrises are chamfered by `chamfer`:
/// the edge a passer-by sees from below. The back edge stands against the wall and stays square.
fn chamfered_slab(
    d: &mut Fixture<'_, '_>,
    outline: &[V3; 4],
    thickness: f64,
    chamfer: f64,
    color: V3,
) -> Result<(), String> {
    // Each edge's line moved inward (left of a counterclockwise edge); the back one stays.
    let lines: Vec<([f64; 2], [f64; 2])> = (0..4)
        .map(|i| {
            let (a, b) = (outline[i], outline[(i + 1) % 4]);
            let (x, y) = (b[0] - a[0], b[1] - a[1]);
            let length = (x * x + y * y).sqrt();
            let (x, y) = (x / length, y / length);
            let moved = if i == 0 { 0. } else { chamfer };
            ([a[0] - y * moved, a[1] + x * moved], [x, y])
        })
        .collect();
    let mut inner = [[0.; 3]; 4];
    for (i, point) in inner.iter_mut().enumerate() {
        let (a, u) = lines[(i + 3) % 4];
        let (b, v) = lines[i];
        let denominator = u[0] * v[1] - u[1] * v[0];
        if denominator.abs() < 1e-9 {
            return Err("A balcony slab's corners turn.".into());
        }
        let t = ((b[0] - a[0]) * v[1] - (b[1] - a[1]) * v[0]) / denominator;
        *point = [a[0] + u[0] * t, a[1] + u[1] * t, -thickness];
    }
    let at = |p: V3, z: f64| [p[0], p[1], z];
    let break_line = -thickness + chamfer;
    d.face("concrete", outline, [0., 0., 1.], color)?;
    d.face("concrete", &inner, [0., 0., -1.], color)?;
    // The back, against the wall.
    d.face(
        "concrete",
        &[
            inner[0],
            inner[1],
            at(outline[1], break_line),
            outline[1],
            outline[0],
            at(outline[0], break_line),
        ],
        [0., -1., 0.],
        color,
    )?;
    for i in 1..4 {
        let (a, b) = (outline[i], outline[(i + 1) % 4]);
        let outward = [b[1] - a[1], a[0] - b[0], 0.];
        d.face(
            "concrete",
            &[at(a, break_line), at(b, break_line), b, a],
            outward,
            color,
        )?;
        let size = (outward[0] * outward[0] + outward[1] * outward[1]).sqrt();
        d.face(
            "concrete",
            &[
                inner[i],
                inner[(i + 1) % 4],
                at(b, break_line),
                at(a, break_line),
            ],
            [outward[0] / size, outward[1] / size, -1.],
            color,
        )?;
    }
    Ok(())
}

/// The unbaked weathering of a native fixture, with the fixture's name as its seed.
fn mesh_weathering(name: &str) -> weathered::Settings {
    weathering(name, 0.)
}

/// The reference shop house's balcony railing around the three open sides of a four-point
/// outline (back left, back right, front right, front left): a low concrete upstand with three
/// steel rails on posts, mitred at the corners.
fn steel_rail(
    d: &mut Fixture<'_, '_>,
    settings: weathered::Settings,
    outline: &[V3; 4],
    steel: V3,
    cap: V3,
    upstand: f64,
) -> Result<(), String> {
    let original = d.pen.clone();
    let path = [outline[0], outline[3], outline[2], outline[1]];
    let segments: Vec<(V3, f64)> = path
        .windows(2)
        .map(|p| {
            let [x, y] = [p[1][0] - p[0][0], p[1][1] - p[0][1]];
            let length = x.hypot(y);
            ([x / length, y / length, 0.], length)
        })
        .collect();
    let turn = |a: V3, b: V3| (a[0] * b[1] - a[1] * b[0]).atan2(a[0] * b[0] + a[1] * b[1]);
    for (i, &(tangent, length)) in segments.iter().enumerate() {
        let miters = [
            i.checked_sub(1)
                .map(|j| (turn(segments[j].0, tangent) / 2.).tan()),
            segments
                .get(i + 1)
                .map(|&(next, _)| -(turn(tangent, next) / 2.).tan()),
        ];
        d.pen = original.facing(path[i], tangent, [-tangent[1], tangent[0], 0.])?;
        d.cuboid("concrete", [0., -0.075, 0.], [length, 0., upstand], cap, "")?;
        d.pen = d.pen.with_weathering(
            d.mesh,
            settings.clone(),
            crate::materialspec::finishes::metal::Kind::Cage,
            None,
            vec!["metal".into()],
        )?;
        let start = -0.035 * miters[0].unwrap_or(0.);
        let end = length - 0.035 * miters[1].unwrap_or(0.);
        for z in [0.59, 0.83, 1.08] {
            d.tube(
                "metal",
                &[[start, -0.035, z], [end, -0.035, z]],
                0.02,
                steel,
                10,
            )?;
        }
        // Few bold posts (4.6 cm) and rails (4 cm): they read as drawn lines from across the
        // street.
        let posts = (length / 1.8).ceil() as usize;
        for j in 0..=posts {
            let x = start + (end - start) * j as f64 / posts as f64;
            d.tube(
                "metal",
                &[[x, -0.035, upstand - 0.02], [x, -0.035, 1.105]],
                0.023,
                steel,
                10,
            )?;
        }
    }
    d.pen = original;
    Ok(())
}

/// `kowloon/anti-climb`: a semicircular steel climbing barrier bolted to the wall.
/// Anchor: bottom-centre on the wall plane (the fan's hub sits at z = radius + 0.04).
/// Parameters: `radius` (m, 0.05–5, 0.5), `color` (#e6e2d6).
fn anti_climb(
    name: &str,
    values: &Values,
    cancelled: &dyn Fn() -> bool,
) -> Result<NativeOutput, String> {
    let mut a = Arguments::new(name, values);
    let radius = a.number("radius", 0.5)?;
    let color = a.color("color", "#e6e2d6")?;
    a.finish()?;
    draw(cancelled, |mesh| {
        // Seven heavy spokes under a heavy rim, where the facades' fan has eleven fine ones.
        balconies::anti_climb_of(
            &mut fixture(mesh, "anti-climb")?,
            0.,
            radius + 0.04,
            radius,
            color,
            &weathering(name, 0.),
            balconies::Fan {
                rim: 0.015,
                spoke: 0.01,
                spokes: 7,
            },
        )
    })
}

const PLANTS: [&str; 3] = ["rubber-plant", "trailing-pothos", "snake-plant"];

/// `kowloon/plant`: one potted plant from the shipped balcony plant meshes. Anchor: the
/// bottom-centre of the pot. Parameters: `model` (`rubber-plant` | `trailing-pothos` |
/// `snake-plant`, `rubber-plant`), `scale` (1), `rotation` (radians about Z, 0), `textured`
/// (balcony-plants atlas, true).
fn plant(
    name: &str,
    values: &Values,
    cancelled: &dyn Fn() -> bool,
) -> Result<NativeOutput, String> {
    let mut a = Arguments::new(name, values);
    let model = a.choice("model", "rubber-plant", &PLANTS)?;
    let scale = a.number("scale", 1.)?;
    let rotation = a.number("rotation", 0.)?;
    let textured = a.boolean("textured", true)?;
    a.finish()?;
    draw(cancelled, |mesh| {
        balcony_props::plant(
            &mut fixture(mesh, "plant")?,
            model,
            [0.; 3],
            scale,
            rotation,
            textured,
        )
    })
}

/// `kowloon/balcony-accessories`: household furnishings on a 1.22 m balcony deck.
/// Anchor: on the wall at deck height, 1.70 m from the bay's left edge.
fn balcony_accessories(
    name: &str,
    values: &Values,
    cancelled: &dyn Fn() -> bool,
) -> Result<NativeOutput, String> {
    let mut a = Arguments::new(name, values);
    let contents = a.choice(
        "contents",
        "plants",
        &["plants", "towel", "pole", "rack", "bare-pole"],
    )?;
    let rail = if a.boolean("steel", false)? {
        balcony_props::DeckRail::Steel
    } else {
        balcony_props::DeckRail::Parapet
    };
    let rack_height = a.bounded("rackHeight", 2.5, 2.0..=2.9)?;
    let mut rng = a.rng()?;
    a.finish()?;
    draw(cancelled, |mesh| {
        balcony_props::dress_deck(
            &mut fixture(mesh, "balcony-accessories")?,
            contents,
            rail,
            rack_height,
            &mut rng,
        )
    })
}

/// `kowloon/plants`: a seeded row of potted plants along a ledge. Anchor: the centre of
/// the row on the wall plane, pots standing on z = 0. Parameters: `width` (m, 1.5),
/// `offset` (m of the pots in front of the wall, 0.2), `textured` (true), `seed`.
fn plants(
    name: &str,
    values: &Values,
    cancelled: &dyn Fn() -> bool,
) -> Result<NativeOutput, String> {
    let mut a = Arguments::new(name, values);
    let width = a.number("width", 1.5)?;
    let offset = a.number("offset", 0.2)?;
    let textured = a.boolean("textured", true)?;
    // Which pots stand where is a catalogue entry's.
    let mut rng = shape_stream("plants", &a.seed()?);
    a.finish()?;
    draw(cancelled, |mesh| {
        household::plants(
            &mut fixture(mesh, "plants")?,
            [-width / 2., width / 2.],
            offset,
            0.,
            &mut rng,
            textured,
        )
    })
}

/// `kowloon/cage`: a welded window cage with fixing hardware, optional corrugated roof and
/// seeded household contents. Anchor: bottom-centre on the wall plane. Parameters: `width`
/// (m, 1.9), `height` (m, 1.6), `depth` (m out from the wall, 0.65), `color` (#7fb0c8),
/// `stocked` (contents, true), `textured` (plant and cloth atlases, true), `seed`, and what a
/// plan fixes instead of the seed: `contents` (`auto` | `plants` | `washing` | `storage`
/// (stacked cartons) | `mixed` | `empty` | `aircon` (an old window unit standing in it),
/// `auto`), `roof` (`auto` | `none` | `sheet`, `auto`) and `roofColor` (of a `sheet` roof,
/// #7f9a6c). The welding, of few bold bars that read from across the street (the facades'
/// own cages are of 12 mm bars 0.11 m apart): `bar` (m, infill bar thickness, 0.004–0.05,
/// 0.018), `rail` (m, frame rail thickness, 0.008–0.08, 0.028), `spacing` (m between infill
/// bars, which share each side evenly, 0.04–0.5, 0.22; the floor's runners and the wall stays
/// are of the bars' weight) and `rust` (the most rust the seed mixes into the paint, 0–1, 0.35); `louvred`
/// (false) turns an `aircon` unit's louvred grille out whatever its model.
fn cage(name: &str, values: &Values, cancelled: &dyn Fn() -> bool) -> Result<NativeOutput, String> {
    let mut a = Arguments::new(name, values);
    let width = a.number("width", 1.9)?;
    let cage = household::Cage {
        span: [-width / 2., width / 2.],
        heights: [0., a.number("height", 1.6)?],
        depth: a.number("depth", 0.65)?,
        color: a.color("color", "#7fb0c8")?,
        stocked: a.boolean("stocked", true)?,
    };
    let textured = a.boolean("textured", true)?;
    const CONTENTS: [&str; 6] = ["auto", "plants", "washing", "storage", "mixed", "empty"];
    let contents = a.text("contents", "auto")?;
    // `aircon`: the cage holds an old window air conditioner (one of the seeded models, its
    // louvred back to the street) standing on the cage's floor, and nothing else; the front's
    // middle rail then runs over the unit, or leaves a gap across it in a cage too low for that.
    let unit = contents == "aircon";
    let contents = if unit { "empty".to_owned() } else { contents };
    let key = a.seed()?;
    let roof = a.text("roof", "auto")?;
    let roof_color = a.color("roofColor", "#7f9a6c")?;
    let plan = household::CagePlan {
        contents: match CONTENTS.iter().position(|c| *c == contents) {
            Some(0) => None,
            Some(index) => Some(CONTENTS[index]),
            None => {
                return Err(format!(
                    "{name}: contents must be one of {}, aircon.",
                    CONTENTS.join(", ")
                ));
            }
        },
        roof: match roof.as_str() {
            "auto" => None,
            "none" => Some(false),
            "sheet" => Some(true),
            _ => return Err(format!("{name}: roof must be one of auto, none, sheet.")),
        },
        roof_color: Some(roof_color),
        bar: Some(a.number("bar", 0.018)?),
        rail: Some(a.number("rail", 0.028)?),
        spacing: Some(a.number("spacing", 0.22)?),
        rust: a.optional_number("rust")?,
        middle: None,
        middle_gap: None,
        bold: true,
        tints: None,
    };
    let louvred = a.boolean("louvred", false)?;
    let mut rng = a.rng()?;
    a.finish()?;
    // Under a budget the roof and the contents are a catalogue entry's; how rusted the cage's
    // paint is, what its roof sheet is painted and the colours of its washing stay the cage's
    // own, drawn from its streams.
    // A caged unit is its cage's entry, so a cage and its unit are one shape together.
    let entry = variant_budget().pick(&mut rng);
    let plan = match entry {
        Some(entry) => {
            let tints = [rng.float(0., 0.35), rng.next_f64(), rng.float(0., 0.6)];
            rng = variants::stream("cage", entry);
            household::CagePlan {
                tints: Some(tints),
                ..plan
            }
        }
        None => plan,
    };
    // The middle rail keeps off a unit's face: above it where the cage has room, else broken
    // across its width.
    let plan = if unit {
        let [w, h] = super::aircon::unit_size(
            SeededRng::from_text(&format!("{key}/unit")),
            variant_budget(),
            entry,
        );
        let top = cage.heights[0] + 0.045 + h + 0.04;
        if (cage.heights[0] + cage.heights[1]) / 2. >= top {
            plan
        } else if top <= cage.heights[1] - 0.08 {
            household::CagePlan {
                middle: Some(top - cage.heights[0]),
                ..plan
            }
        } else {
            household::CagePlan {
                middle_gap: Some([-w / 2. - 0.02, w / 2. + 0.02]),
                ..plan
            }
        }
    } else {
        plan
    };
    draw(cancelled, |mesh| {
        // Washing in a catalogued cage is the entry's garments in the cage's own colours.
        laundry::with_dyes(entry.is_some().then_some(key.as_str()), || {
            household::planned_cage(
                &mut fixture(mesh, "cage")?,
                &cage,
                &mut rng,
                None,
                textured,
                &plan,
            )
        })?;
        if unit {
            // Drawn after the cage from a stream of its own, so the cage stays the seed's.
            super::aircon::air_conditioner_with(
                &mut fixture(mesh, "cage")?,
                0.,
                cage.heights[0] + 0.045,
                0.,
                &mut SeededRng::from_text(&format!("{key}/unit")),
                None,
                super::aircon::Options {
                    plates: false,
                    louvred,
                    weight: BOLD,
                    variants: variant_budget(),
                    entry,
                },
            )?;
        }
        Ok(())
    })
}

/// `kowloon/back-door`: a plain steel service door in its wall opening: an angle frame, a
/// flush leaf with a louvred vent at its head and foot, a kick plate, hinges, a lever handle
/// and a concrete threshold. Anchor: bottom-centre of the opening on the wall plane; the leaf
/// stands in the recess behind it. Parameters: `width` (m, 0.6–2, 0.9), `height` (m, 1.8–3.2,
/// 2.05), `recess` (m, 0.05–0.6, 0.23), `color` (#2f4f43), `trim` (#ddd2bc), `seed` (which
/// side it hangs on, dents in its paint's shade).
fn back_door(
    name: &str,
    values: &Values,
    cancelled: &dyn Fn() -> bool,
) -> Result<NativeOutput, String> {
    let mut a = Arguments::new(name, values);
    let width = a.bounded("width", 0.9, 0.6..=2.)?;
    let height = a.bounded("height", 2.05, 1.8..=3.2)?;
    let recess = a.bounded("recess", 0.23, 0.05..=0.6)?;
    let color = a.color("color", "#2f4f43")?;
    let trim = a.color("trim", "#ddd2bc")?;
    // `louvres`: false leaves the leaf plain, without its pressed vents (true).
    let louvres = a.boolean("louvres", true)?;
    let mut rng = a.rng()?;
    a.finish()?;
    let shade = crate::materialspec::color::shade;
    let (left, right) = (-width / 2., width / 2.);
    let (back, face) = (-recess + 0.01, -recess + 0.055);
    draw(cancelled, |mesh| {
        let d = &mut fixture(mesh, "back-door")?;
        // The dark of the passage behind, should the leaf ever be left out of a look.
        d.panel(
            "pane",
            [left, right, 0., height],
            back - 0.005,
            srgb("#1b2225"),
        )?;
        let frame = shade(color, 0.8);
        for x in [left, right - 0.05] {
            d.frame_box([x, back, 0.], [x + 0.05, face + 0.02, height], frame)?;
        }
        d.frame_box(
            [left + 0.05, back, height - 0.05],
            [right - 0.05, face + 0.02, height],
            frame,
        )?;
        let (x0, x1, z0, z1) = (left + 0.055, right - 0.055, 0.03, height - 0.055);
        let paint = shade(color, rng.float(0.85, 1.1));
        d.cuboid("paint", [x0, back + 0.01, z0], [x1, face, z1], paint, "")?;
        // Pressed louvres at the head and the foot of the leaf.
        for base in [z0 + 0.22, z1 - 0.42] {
            for slat in 0..if louvres { 5 } else { 0 } {
                let z = base + slat as f64 * 0.04;
                d.sheet(
                    "paint",
                    &[
                        [x0 + 0.12, face, z + 0.034],
                        [x1 - 0.12, face, z + 0.034],
                        [x1 - 0.12, face + 0.014, z],
                        [x0 + 0.12, face + 0.014, z],
                    ],
                    shade(paint, 0.8),
                )?;
            }
        }
        d.cuboid(
            "metal",
            [x0 + 0.02, face, z0 + 0.01],
            [x1 - 0.02, face + 0.003, z0 + 0.17],
            srgb("#8d8a80"),
            "",
        )?;
        let hung_left = rng.chance(0.5);
        let (hinge, lock) = if hung_left {
            (x0, x1 - 0.09)
        } else {
            (x1 - 0.02, x0 + 0.09)
        };
        for z in [z0 + 0.22, (z0 + z1) / 2., z1 - 0.22] {
            d.cuboid(
                "metal",
                [hinge, face, z - 0.05],
                [hinge + 0.02, face + 0.012, z + 0.05],
                frame,
                "",
            )?;
        }
        d.cuboid(
            "metal",
            [lock - 0.03, face, 0.94],
            [lock + 0.03, face + 0.004, 1.12],
            srgb("#8d8a80"),
            "",
        )?;
        let turn = if hung_left { -0.1 } else { 0.1 };
        d.tube(
            "metal",
            &[
                [lock, face, 1.05],
                [lock, face + 0.04, 1.05],
                [lock + turn, face + 0.04, 1.05],
            ],
            0.009,
            srgb("#a39f92"),
            8,
        )?;
        // The threshold stands on the ground: its underside is never seen, and would lie in
        // the plane of the wall's own foot.
        d.cuboid(
            "concrete",
            [left - 0.03, -recess, -0.03],
            [right + 0.03, 0.1, 0.025],
            trim,
            "d",
        )
    })
}

/// `kowloon/drying-rack`: bamboo poles on two wall arms, hung with seeded washing.
/// Anchor: the centre of the arms' wall fixings, at the arm height; the washing hangs below
/// z = 0. Parameters: `width` (m between the arms, 1.5), `depth` (m of arm reach, 0.6),
/// `textured` (true), `weight` (how heavy the arms, poles and pegs are drawn: 1 their own
/// size, with three poles on a deep rack; 2 the weight of a drawing, with two; 1–3, 2),
/// `seed`.
fn drying_rack(
    name: &str,
    values: &Values,
    cancelled: &dyn Fn() -> bool,
) -> Result<NativeOutput, String> {
    let mut a = Arguments::new(name, values);
    let width = a.number("width", 1.5)?;
    let depth = a.number("depth", 0.6)?;
    let textured = a.boolean("textured", true)?;
    let weight = a.bounded("weight", BOLD, 1. ..=3.)?;
    // The washing on the poles is a catalogue entry's: which garments hang where. Their
    // colours are the rack's own, so racks of one entry are one geometry in many colourings.
    let key = a.seed()?;
    let catalogued = variant_budget()
        .pick(&mut SeededRng::from_text(&key))
        .is_some();
    let mut rng = shape_stream("drying-rack", &key);
    a.finish()?;
    draw(cancelled, |mesh| {
        laundry::with_dyes(catalogued.then_some(key.as_str()), || {
            household::drying_rack_with(
                &mut fixture(mesh, "drying-rack")?,
                [-width / 2., width / 2.],
                0.,
                depth,
                &mut rng,
                None,
                textured,
                weight,
            )
        })
    })
}

/// `kowloon/drying-pole`: a socketed bamboo pole projecting from the wall, carrying
/// seeded hangers. Anchor: the wall socket. Parameters: `length` (m, 0.35–20, 1.6),
/// `textured` (true), `weight` (of the pole, its socket and the hangers, as
/// `kowloon/drying-rack`), `seed`.
fn drying_pole(
    name: &str,
    values: &Values,
    cancelled: &dyn Fn() -> bool,
) -> Result<NativeOutput, String> {
    let mut a = Arguments::new(name, values);
    let length = a.number("length", 1.6)?;
    let textured = a.boolean("textured", true)?;
    let weight = a.bounded("weight", BOLD, 1. ..=3.)?;
    let mut rng = a.rng()?;
    a.finish()?;
    draw(cancelled, |mesh| {
        household::drying_pole_with(
            &mut fixture(mesh, "drying-pole")?,
            0.,
            0.,
            length,
            &mut rng,
            None,
            textured,
            weight,
        )
    })
}

/// `kowloon/drying-lines`: three roof drying lines between T-posts, hung with seeded
/// washing (roof frame). Anchor: the centre between the two post feet, on z = 0.
/// Parameters: `length` (m between the posts, 0.3–20, 3.5), `textured` (true), `weight` (of
/// the posts, lines and pegs, as `kowloon/drying-rack`), `seed`.
fn drying_lines(
    name: &str,
    values: &Values,
    cancelled: &dyn Fn() -> bool,
) -> Result<NativeOutput, String> {
    let mut a = Arguments::new(name, values);
    let length = a.number("length", 3.5)?;
    let textured = a.boolean("textured", true)?;
    let weight = a.bounded("weight", BOLD, 1. ..=3.)?;
    let mut rng = a.rng()?;
    a.finish()?;
    draw(cancelled, |mesh| {
        household::drying_lines_with(
            &mut on(mesh, room_pen("drying-lines", [0.; 3])?)?,
            [-length / 2., length / 2.],
            0.,
            &mut rng,
            None,
            textured,
            weight,
        )
    })
}

/// `kowloon/awning`: a household awning, settled canvas or corrugated sheet on steel
/// brackets. Anchor: the centre of its top edge on the wall plane; it projects `depth`
/// and falls `drop`. Parameters: `width` (m, 2), `depth` (m, 0.9), `drop` (m, 0.35),
/// `canvas` (true; false gives corrugated sheet), `color` (#3f7f5f), `hem` (#e8dfc0),
/// `seed` (canvas folds).
fn awning(
    name: &str,
    values: &Values,
    cancelled: &dyn Fn() -> bool,
) -> Result<NativeOutput, String> {
    let mut a = Arguments::new(name, values);
    let width = a.number("width", 2.)?;
    let envelope = tarps::Envelope {
        x0: -width / 2.,
        x1: width / 2.,
        z: 0.,
        depth: a.number("depth", 0.9)?,
        drop: a.number("drop", 0.35)?,
        valance: 0.,
    };
    let style = super::palette::Awning {
        canvas: a.boolean("canvas", true)?,
        base: a.color("color", "#3f7f5f")?,
        hem: a.color("hem", "#e8dfc0")?,
    };
    // `poles`: steel poles under the front edge, standing on the ground `stand` m below the
    // anchor (both 0 for none).
    let poles = a.integer("poles", 0, 0..=16)?;
    let stand = a.bounded("stand", 0., 0. ..=20.)?;
    let key = a.seed()?;
    a.finish()?;
    draw(cancelled, |mesh| {
        let d = &mut fixture(mesh, "awning")?;
        household::awning(d, envelope, &style, &key, None)?;
        if poles > 0 && stand > envelope.drop {
            street::poles(
                d,
                [envelope.x0, envelope.x1],
                envelope.depth,
                -envelope.drop,
                -stand,
                poles,
            )?;
        }
        Ok(())
    })
}

/// `kowloon/tarp`: a fitted canvas shop awning with optional valance and stripes. Anchor:
/// the centre of its top edge on the wall plane. Parameters: `width` (m, 3.2), `depth` (m,
/// 1.3), `drop` (m, 0.35), `valance` (m, 0–0.6, 0.28), `color` (#3f7f5f), `hem` (#e8dfc0),
/// `stripes` (false), `stripe` (#d8a030), `stripe_width` (m, 0.24), `seed` (canvas forms).
fn tarp(name: &str, values: &Values, cancelled: &dyn Fn() -> bool) -> Result<NativeOutput, String> {
    let mut a = Arguments::new(name, values);
    let width = a.number("width", 3.2)?;
    let envelope = tarps::Envelope {
        x0: -width / 2.,
        x1: width / 2.,
        z: 0.,
        depth: a.number("depth", 1.3)?,
        drop: a.number("drop", 0.35)?,
        valance: a.number("valance", 0.28)?,
    };
    let tint = a.color("color", "#3f7f5f")?;
    let hem = a.color("hem", "#e8dfc0")?;
    let stripes = a.boolean("stripes", false)?;
    let pattern = tarps::Pattern {
        color: a.color("stripe", "#d8a030")?,
        width: a.number("stripe_width", 0.24)?,
    };
    // `poles` and `stand`: as for `kowloon/awning`.
    let poles = a.integer("poles", 0, 0..=16)?;
    let stand = a.bounded("stand", 0., 0. ..=20.)?;
    let key = a.seed()?;
    a.finish()?;
    draw(cancelled, |mesh| {
        let d = &mut fixture(mesh, "tarp")?;
        tarps::canvas(
            d,
            envelope,
            tint,
            hem,
            &key,
            None,
            stripes.then_some(pattern),
        )?;
        if poles > 0 && stand > envelope.drop {
            street::poles(
                d,
                [envelope.x0, envelope.x1],
                envelope.depth,
                -envelope.drop,
                -stand,
                poles,
            )?;
        }
        Ok(())
    })
}

/// `kowloon/wall-lamp`: a caged bulkhead wall lamp. Anchor: bottom-centre on the wall
/// plane. Parameters: `style` (`bulkhead`, a boxed glass behind two bars, or `round`, a domed
/// glass in a wire cage on a round wall plate; `bulkhead`).
fn wall_lamp(
    name: &str,
    values: &Values,
    cancelled: &dyn Fn() -> bool,
) -> Result<NativeOutput, String> {
    let mut a = Arguments::new(name, values);
    let round = a.text("style", "bulkhead")?;
    if round != "bulkhead" && round != "round" {
        return Err(format!("{name}: style must be one of bulkhead, round."));
    }
    // `guard`: m of wire the cage is bent of (0.004–0.04, 0.018: a heavy guard of two bars or
    // a ring and two hoops, where the facades' lamps have 8–14 mm wire).
    let guard = a.bounded("guard", 0.018, 0.004..=0.04)?;
    a.finish()?;
    draw(cancelled, |mesh| {
        let d = &mut fixture(mesh, "wall-lamp")?;
        if round == "round" {
            household::guarded_round_wall_lamp(d, 0., 0., &weathering(name, 0.), Some(guard))
        } else {
            household::guarded_wall_lamp(d, 0., 0., &weathering(name, 0.), Some(guard))
        }
    })
}

/// `kowloon/meter-bank`: a row of electricity meters with their rising conduits.
/// Anchor: bottom-centre of the row on the wall plane. Parameters: `count` (1–16, 4),
/// `weight` (how heavy the conduits and their clips are drawn: 1 their own size, 2 the
/// weight of a drawing; 1–3, 2), `seed` (housing shade).
fn meter_bank(
    name: &str,
    values: &Values,
    cancelled: &dyn Fn() -> bool,
) -> Result<NativeOutput, String> {
    let mut a = Arguments::new(name, values);
    let count = a.integer("count", 4, 1..=16)?;
    let weight = a.bounded("weight", BOLD, 1. ..=3.)?;
    let mut rng = a.rng()?;
    a.finish()?;
    let x = -(count as f64 * 0.3 - 0.06) / 2.;
    draw(cancelled, |mesh| {
        household::meter_bank_with(
            &mut fixture(mesh, "meter-bank")?,
            x,
            0.,
            count,
            &mut rng,
            &weathering(name, 0.),
            weight,
        )
    })
}

/// `kowloon/roller-shutter`: a corrugated roller shutter with guides and head box.
/// Anchor: bottom-centre of the opening on the wall plane. Parameters: `width` (m, 1.2),
/// `height` (m to the head, 2.2), `raised` (m the curtain is rolled up from the floor, 0),
/// `color` (#8f969a), `slat` (m from one slat's crest to the next, 0.04–0.5, 0.15: few deep
/// slats, which read from across a street).
fn roller_shutter(
    name: &str,
    values: &Values,
    cancelled: &dyn Fn() -> bool,
) -> Result<NativeOutput, String> {
    let mut a = Arguments::new(name, values);
    let width = a.number("width", 1.2)?;
    let height = a.number("height", 2.2)?;
    let raised = a.number("raised", 0.)?;
    let color = a.color("color", "#8f969a")?;
    let slats = shutter_slats(&mut a)?;
    a.finish()?;
    draw(cancelled, |mesh| {
        shutters::slatted_roller_shutter(
            &pen("roller-shutter")?,
            mesh,
            [-width / 2., width / 2., raised, height],
            color,
            &weathering(name, 0.),
            [0.22, 0.],
            slats,
        )
    })
}

/// Reads `slat`, the pitch of a shutter's slats, and gives it with the rise that suits it.
fn shutter_slats(a: &mut Arguments<'_>) -> Result<[f64; 2], String> {
    let [bold, rise] = shutters::BOLD_SLATS;
    let pitch = a.bounded("slat", bold, 0.04..=0.5)?;
    Ok([pitch, (rise * pitch / bold).clamp(0.005, 0.04)])
}

/// `kowloon/entrance`: a tenement entrance (single, double, glazed or steel door with its
/// frame, transom, threshold, hardware and posters) placed within a bay. Anchor:
/// bottom-centre of the bay on the wall plane; the seed chooses the door's design and its
/// position within the bay. Parameters: `width` (m of bay, 1.5–100, 1.6), `height` (m of
/// storey, 2.2–50, 3), `trim` (#ccc7b8), `posters` (true), `detail` (0–2, 1), `seed`, and what
/// a plan fixes instead of the seed: `door` (`auto` | `single` | `double`: painted panelled
/// leaves; `glazed`: a half-glazed timber leaf; `steel`; `auto`), `color` (the leaves' paint,
/// used when `door` is not `auto`, #2f4f43) and `transom` (`auto` | `glazed` | `mesh`: an open
/// grid of bars | `none`, `auto`).
fn entrance(
    name: &str,
    values: &Values,
    cancelled: &dyn Fn() -> bool,
) -> Result<NativeOutput, String> {
    let mut a = Arguments::new(name, values);
    let width = a.number("width", 1.6)?;
    let height = a.number("height", 3.)?;
    let trim = a.color("trim", "#ccc7b8")?;
    let posters = a.boolean("posters", true)?;
    let detail = a.integer("detail", 1, 0..=2)?;
    let color = a.color("color", "#2f4f43")?;
    let design = door_design(&mut a, color)?;
    let key = a.seed()?;
    a.finish()?;
    let settings = doors::Settings {
        weathering: weathering(&key, 0.),
        timber: timber::Settings::default(),
        trim,
        detail,
        posters,
    };
    let unit = doors::Unit {
        u0: -width / 2.,
        u1: width / 2.,
        height,
        key: key.clone(),
    };
    draw(cancelled, |mesh| {
        doors::planned_entrance(
            &mut fixture(mesh, "entrance")?,
            &unit,
            &settings,
            &mut SeededRng::from_text(&key),
            &design,
        )
        .map(|_| ())
    })
}

/// Reads the `door` and `transom` choices of an entrance; a named door is painted `paint`.
fn door_design(a: &mut Arguments<'_>, paint: V3) -> Result<doors::Design, String> {
    let style = match a.text("door", "auto")?.as_str() {
        "auto" => None,
        "single" => Some(doors::Style::Single),
        "double" => Some(doors::Style::Double),
        "glazed" => Some(doors::Style::Glazed),
        "steel" => Some(doors::Style::Steel),
        _ => {
            return Err(format!(
                "{}: door must be one of auto, single, double, glazed, steel.",
                a.name()
            ));
        }
    };
    let transom = match a.text("transom", "auto")?.as_str() {
        "auto" => None,
        "glazed" => Some(doors::Transom::Glazed),
        "mesh" => Some(doors::Transom::Mesh),
        "none" => Some(doors::Transom::None),
        _ => {
            return Err(format!(
                "{}: transom must be one of auto, glazed, mesh, none.",
                a.name()
            ));
        }
    };
    // `panels`: the pressed panels of each painted or steel leaf (1–4; 0 leaves the door's three).
    let panels = a.integer("panels", 0, 0..=4)?;
    // `lamp`: the lamp over the door, `bulkhead` (boxed) or `round` (as `kowloon/wall-lamp`).
    let lamp = a.text("lamp", "bulkhead")?;
    if lamp != "bulkhead" && lamp != "round" {
        return Err(format!(
            "{}: lamp must be one of bulkhead, round.",
            a.name()
        ));
    }
    Ok(doors::Design {
        style,
        paint: style.map(|_| paint),
        transom,
        fit: None,
        panels: (panels > 0).then_some(panels),
        round_lamp: lamp == "round",
    })
}

/// `kowloon/ground-bay`: one ground-floor shopfront bay: shutter, gate, entrance, open shop
/// front or service door, with its signs. Anchor: bottom-centre of the bay on the wall
/// plane. Parameters: `kind` (`shutter` | `gate` | `door` | `shop` | `service`, `shutter`),
/// `width` (m, 1.5–40, 3.6), `height` (m of storey, 2.2–50, 3.4), `frame` (#2f4f43), `trim`
/// (#ccc7b8), `shutter` (#5a6f68), `accent` (#5f8a72), `posters` (true), `signs` (draw the
/// bay's shop signs, true), `seed`, and what a plan fixes instead of the seed: `door` and
/// `transom` (a door bay's entrance, as `kowloon/entrance`; a named door is painted `frame`),
/// `lamp` (the lamp over a door, `bulkhead` or `round`),
/// `opening` (m; the head height of a wall opening as wide as the bay, which a shutter then
/// fills, closed and painted `shutter`, and a door's frame and transom fill; 0: unfitted),
/// `head` (m of a shutter's head box, 0.1–1, 0.22) and `headRust` (0–1, 0), `panels` (of each
/// named leaf, 1–4; 0: three), `gate` (the lattice's paint), `gateBars` (its bars' width,
/// 0.5–3 times) and `gateBacking` (sheet steel leaves behind it, the paint times this; 0: none).
fn ground_bay(
    name: &str,
    values: &Values,
    cancelled: &dyn Fn() -> bool,
) -> Result<NativeOutput, String> {
    let mut a = Arguments::new(name, values);
    let kind = a.choice(
        "kind",
        "shutter",
        &["shutter", "gate", "door", "shop", "service"],
    )?;
    let width = a.number("width", 3.6)?;
    let height = a.number("height", 3.4)?;
    let style = ground::Style {
        frame: a.color("frame", "#2f4f43")?,
        trim: a.color("trim", "#ccc7b8")?,
        shutter: a.color("shutter", "#5a6f68")?,
        accent: a.color("accent", "#5f8a72")?,
    };
    let posters = a.boolean("posters", true)?;
    let signs = a.boolean("signs", true)?;
    let opening = a.bounded("opening", 0., 0. ..=50.)?;
    let plan = ground::Plan {
        door: door_design(&mut a, style.frame)?,
        fit: (opening > 0.).then_some(opening),
        shutter_head: Some(a.bounded("head", 0.22, 0.1..=1.)?),
        head_rust: a.bounded("headRust", 0., 0. ..=1.)?,
        // `gate`: the paint of a gate's lattice (#647a6b). `gateBars`: how many times as wide
        // its uprights and links are (0.5–3, 1). `gateBacking`: 0 shows the timber doors behind
        // the lattice; more closes sheet steel leaves behind it, the lattice's paint times this
        // (0–2, 0).
        gate: Some(a.color("gate", "#647a6b")?),
        gate_bars: None,
        gate_backing: None,
        gate_lattice: None,
        shutter_slats: None,
    };
    let bars = a.bounded("gateBars", 1., 0.5..=3.)?;
    let backing = a.bounded("gateBacking", 0., 0. ..=2.)?;
    // `gateSpacing`: m between the lattice's uprights (0.08–0.45, 0.22). An item's gate is a
    // few bold bars (uprights 2.2 cm wide, links 1.6 cm, before `gateBars`), which read from
    // across a street. `slat`: m between a shutter's slats (0.04–0.5, 0.15).
    let spacing = a.bounded("gateSpacing", 0.22, 0.08..=0.45)?;
    let plan = ground::Plan {
        gate_bars: (bars != 1.).then_some(bars),
        gate_backing: (backing > 0.)
            .then(|| plan.gate.unwrap_or_default().map(|v| (v * backing).min(1.))),
        gate_lattice: Some([0.022, 0.016, spacing]),
        shutter_slats: Some(shutter_slats(&mut a)?),
        ..plan
    };
    let key = a.seed()?;
    a.finish()?;
    let kit = kit(&key, 1, 0.)?;
    let unit = doors::Unit {
        u0: -width / 2.,
        u1: width / 2.,
        height,
        key: key.clone(),
    };
    draw(cancelled, |mesh| {
        let proposals = ground::planned(
            &mut fixture(mesh, "ground-bay")?,
            kind,
            &unit,
            &ground::Settings {
                kit: &kit,
                style: &style,
                posters,
            },
            &mut SeededRng::from_text(&key),
            &plan,
        )?;
        if signs {
            for proposal in &proposals {
                proposal.draw(mesh, &|_| 1., kit.settings())?;
            }
        }
        Ok(())
    })
}

/// `kowloon/washing`: a seeded row of laundry on a line or pole, with the line or pole
/// itself. Anchor: the centre of the line on the wall plane; the line runs `offset` in
/// front of the wall at z = 0 and the washing hangs below it. Parameters: `support` (`line`
/// | `pole`, `line`), `length` (m, 3), `drop` (m of room below the line, 1.5), `fill`
/// (0–1 share of the line used, 1), `offset` (m, 0.3), `textured` (cloth atlas, true),
/// `seed`.
fn washing(
    name: &str,
    values: &Values,
    cancelled: &dyn Fn() -> bool,
) -> Result<NativeOutput, String> {
    let mut a = Arguments::new(name, values);
    let support: laundry::Support = a.choice("support", "line", &["line", "pole"])?;
    let length = a.number("length", 3.)?;
    let options = laundry::WashingOptions {
        fill: a.number("fill", 1.)?,
        drop: a.number("drop", 1.5)?,
        support,
    };
    let offset = a.number("offset", 0.3)?;
    let textured = a.boolean("textured", true)?;
    // `weight`: how heavy the line or pole and the pegs are drawn (1 their own size, 2 the
    // weight of a drawing; 1–3, 2).
    let weight = a.bounded("weight", BOLD, 1. ..=3.)?;
    let mut rng = a.rng()?;
    a.finish()?;
    let span = [-length / 2., length / 2.];
    draw(cancelled, |mesh| {
        let d = &mut on(mesh, pen("washing")?.moved([0., offset, 0.])?)?;
        laundry::washing_with(d, span, 0., &mut rng, &options, textured, weight)?;
        d.tube(
            "paint",
            &[[span[0], 0., 0.], [span[1], 0., 0.]],
            if support == laundry::Support::Line {
                0.006 + 0.002 * (weight - 1.)
            } else {
                0.016 + 0.004 * (weight - 1.)
            },
            [0.4; 3],
            8,
        )
    })
}

/// `kowloon/hangers`: a seeded row of clothes hangers on a sloping rail, with the rail.
/// Anchor: on the wall plane below the rail's centre, at the height of its low (left) end;
/// the rail runs `offset` in front of the wall from z = 0 rising by `slope` per meter, and
/// the garments hang across it. Parameters: `length` (m, 3), `slope` (0.03), `reach` (m of
/// half-width room per garment, 0.6), `drop` (m, 1.5), `offset` (m, 0.5), `textured`
/// (true), `seed`.
fn hangers(
    name: &str,
    values: &Values,
    cancelled: &dyn Fn() -> bool,
) -> Result<NativeOutput, String> {
    let mut a = Arguments::new(name, values);
    let length = a.number("length", 3.)?;
    let row = laundry::HangerRow {
        span: [-length / 2., length / 2.],
        z: 0.,
        slope: a.number("slope", 0.03)?,
        reach: a.number("reach", 0.6)?,
        drop: a.number("drop", 1.5)?,
    };
    let offset = a.number("offset", 0.5)?;
    let textured = a.boolean("textured", true)?;
    // `weight`: how heavy the rail and the hangers' bars and hooks are drawn (1–3, 2).
    let weight = a.bounded("weight", BOLD, 1. ..=3.)?;
    let mut rng = a.rng()?;
    a.finish()?;
    draw(cancelled, |mesh| {
        let d = &mut on(mesh, pen("hangers")?.moved([0., offset, 0.])?)?;
        laundry::hangers_with(d, &row, &mut rng, textured, weight)?;
        d.tube(
            "paint",
            &[[row.span[0], 0., 0.], [row.span[1], 0., row.slope * length]],
            0.016 + 0.004 * (weight - 1.),
            [0.4; 3],
            8,
        )
    })
}

impl Natives {
    pub fn new() -> Self {
        let registered: &[(&'static str, Generate)] = &[
            ("kowloon/aircon", aircon),
            ("kowloon/condenser", condenser),
            ("kowloon/window", window),
            ("kowloon/security-bars", security_bars),
            ("kowloon/wall-vent", wall_vent),
            ("kowloon/roof-outlet", roof_outlet),
            ("kowloon/riser-duct", riser_duct),
            ("kowloon/downpipe", downpipe),
            ("kowloon/pipe-elbow", pipe_elbow),
            ("kowloon/balcony", balcony),
            ("kowloon/anti-climb", anti_climb),
            ("kowloon/plant", plant),
            ("kowloon/plants", plants),
            ("kowloon/balcony-accessories", balcony_accessories),
            ("kowloon/cage", cage),
            ("kowloon/back-door", back_door),
            ("kowloon/drying-rack", drying_rack),
            ("kowloon/drying-pole", drying_pole),
            ("kowloon/drying-lines", drying_lines),
            ("kowloon/awning", awning),
            ("kowloon/tarp", tarp),
            ("kowloon/board-sign", board_sign),
            ("kowloon/wall-lamp", wall_lamp),
            ("kowloon/entry-details", threshold::entry_details),
            ("kowloon/service-details", threshold::service_details),
            ("kowloon/roll-blind", threshold::roll_blind),
            ("kowloon/ceiling-bulkhead", bulkhead::bulkhead),
            ("kowloon/wall-extraction-grille", extraction_grille::grille),
            (
                "kowloon/maintenance-station",
                maintenance_surface::maintenance_station,
            ),
            ("kowloon/passage-drain", drain::drain),
            ("kowloon/duct-register", duct_register::item),
            ("kowloon/passage-sign-lamp", passage_lamp::sign_lamp),
            ("kowloon/passage-stencil", passage_stencil::stencil),
            ("kowloon/utility-cabinet", cabinet::cabinet),
            ("kowloon/meter-bank", meter_bank),
            ("kowloon/roller-shutter", roller_shutter),
            ("kowloon/entrance", entrance),
            ("kowloon/ground-bay", ground_bay),
            ("kowloon/water-tank", water_tank),
            ("kowloon/stair-hut", stair_hut),
            ("kowloon/aerial", aerial),
            ("kowloon/ultra-roof", roof_details::ultra_roof),
            ("kowloon/rooftop-shack", rooftop_shack),
            ("kowloon/rooftop", rooftop_deck),
            ("kowloon/washing", washing),
            ("kowloon/hangers", hangers),
            ("kowloon/sign", sign),
            ("kowloon/blade-sign", blade_sign),
            ("kowloon/hung-sign", hung_sign),
            ("kowloon/grocer-prop", grocer_prop),
            ("kowloon/shelving", shelving),
            ("kowloon/counter", counter),
            ("kowloon/crate", crate_box),
            ("kowloon/bottle-crate", bottle_crate),
            ("kowloon/counter-scale", counter_scale),
            ("kowloon/price-card", price_card),
            ("kowloon/pendant-lamp", pendant_lamp),
            ("kowloon/ceiling-fan", ceiling_fan),
            ("kowloon/tube-light", tube_light),
            ("kowloon/twin-strip-housing", twin_strip_housing),
            ("kowloon/wall-clock", wall_clock),
            ("kowloon/calendar", calendar),
            ("kowloon/hanging-scale", hanging_scale),
            ("kowloon/stool", stool),
            ("kowloon/shop-room", street::storefronts::shop_room),
            ("kowloon/street-stock", street::storefronts::street_stock),
            ("kowloon/pavement", street::pavement::pavement),
            ("kowloon/road", street::road),
            ("kowloon/concrete-member", street::concrete_member),
            ("kowloon/wall-slab", procedural_wall::slab),
            ("kowloon/wall-notices", procedural_wall::notices),
            ("kowloon/spandrel-patch", procedural_wall::spandrel_patch),
            ("kowloon/street-tree", street::street_tree),
            ("kowloon/weed-blades", weeds::blades),
            ("kowloon/weed-underpainting", weeds::painted),
            ("kowloon/pavement-corner", street::pavement::pavement_corner),
            (
                "kowloon/pedestrian-avenue",
                street::pavement::pedestrian_avenue,
            ),
            ("kowloon/street-lamp", street::street_lamp),
            ("kowloon/street-cart", street::street_cart),
            ("kowloon/cornice", street::cornice),
            ("kowloon/fan-divider", street::fan_divider),
            ("kowloon/tile-deck", street::tile_deck),
            ("kowloon/conduit", street::conduit),
            ("kowloon/balcony-door", street::balcony_door),
            ("kowloon/rail", street::rail),
            ("kowloon/ladder", street::ladder),
            ("kowloon/sagging-tarp", cloth::sagging_tarp),
            ("kowloon/sheet-canopy", cloth::sheet_canopy),
            ("kowloon/party", party::party),
            ("kowloon/cable", hardware::cable),
            ("kowloon/junction-box", hardware::junction_box),
            ("kowloon/roof-clutter", hardware::roof_clutter),
        ];
        Self {
            generators: registered.iter().copied().collect(),
        }
    }
}
impl Default for Natives {
    fn default() -> Self {
        Self::new()
    }
}
impl NativeGenerators for Natives {
    fn preserve_signed_zero(&self, material_slot: &str) -> bool {
        // The exporter derives tangent frames for the stock atlases from their
        // indexed triangles. Keep those smoothing boundaries across placements.
        super::city::uses_stock_material(material_slot)
            || superspec_catalog::material(&format!("builtin:{material_slot}"))
                .is_some_and(|material| material.normal_texture.is_some())
    }

    fn identity(&self, name: &str) -> Option<String> {
        self.generators
            .contains_key(name)
            .then(|| format!("{name}@{VERSION}"))
    }
    fn names(&self) -> Vec<String> {
        self.generators
            .keys()
            .map(|name| (*name).to_owned())
            .collect()
    }
    fn generate(
        &self,
        name: &str,
        parameters: &Values,
        cancelled: &dyn Fn() -> bool,
    ) -> Result<NativeOutput, String> {
        let generate = self
            .generators
            .get(name)
            .ok_or_else(|| format!("Unknown native generator {name}."))?;
        // Every generator takes the graphics detail and the variant budget. They reach the
        // mesh each one draws into (see `draw`) and its catalogue picks (see
        // `variant_budget`), so a generator's own parameters stay what they were.
        let detail = parse_detail(parameters.get(DETAIL_PARAMETER))
            .map_err(|error| format!("{name}: {error}"))?;
        let budget = variants::parse(parameters.get(variants::PARAMETER))
            .map_err(|error| format!("{name}: {error}"))?;
        let own = without_render_choices(parameters);
        graphics_detail::with_requested(detail, || {
            variants::with_requested(budget, || {
                generate(name, own.as_ref().unwrap_or(parameters), cancelled)
            })
        })
    }
    fn features(&self, name: &str, parameters: &Values) -> Vec<Feature> {
        // Features are the same at every graphics detail and variant budget.
        let own = without_render_choices(parameters);
        let parameters = own.as_ref().unwrap_or(parameters);
        match name {
            "kowloon/party" => party::features(name, parameters),
            "kowloon/riser-duct" => riser_duct_features(name, parameters),
            "kowloon/pedestrian-avenue" => {
                street::pavement::pedestrian_avenue_features(name, parameters)
            }
            "kowloon/street-lamp" => street::street_lamp_features(name, parameters),
            _ => vec![],
        }
    }
    fn prototype(&self, name: &str, parameters: &Values) -> Option<NativePrototype> {
        prototypes::describe(name, parameters)
    }
    fn prototype_lod_group(
        &self,
        prototype: &crate::itemspec::definition::Prototype,
    ) -> Option<String> {
        prototype_lod_group(prototype)
    }
    fn prototype_meshes(
        &self,
        name: &str,
        content: &Values,
        cancelled: &dyn Fn() -> bool,
    ) -> Result<NativeOutput, String> {
        prototypes::meshes(name, content, cancelled, &|parameters| {
            self.generate(name, parameters, cancelled)
        })
        .unwrap_or_else(|| self.generate(name, content, cancelled))
    }
}

/// `parameters` less the graphics detail and the variant budget, when they carry either.
fn without_render_choices(parameters: &Values) -> Option<Values> {
    const CHOICES: [&str; 2] = [DETAIL_PARAMETER, variants::PARAMETER];
    CHOICES
        .iter()
        .any(|choice| parameters.contains_key(*choice))
        .then(|| {
            let mut own = parameters.clone();
            for choice in CHOICES {
                own.remove(choice);
            }
            own
        })
}
/// The key of the group of prototypes that are `prototype` at every graphics detail: its key
/// computed without the detail. `None` where its content names no detail.
pub fn prototype_lod_group(prototype: &crate::itemspec::definition::Prototype) -> Option<String> {
    let mut content = prototype.content.clone();
    content.remove(DETAIL_PARAMETER)?;
    crate::itemspec::definition::Prototype::key(
        &prototype.kind,
        &prototype.name,
        &prototype.identity,
        &content,
        prototype.mirrored,
    )
    .ok()
}

/// The shared registry handed to ItemSpec hosts.
pub fn natives() -> Arc<dyn NativeGenerators> {
    Arc::new(Natives::new())
}
