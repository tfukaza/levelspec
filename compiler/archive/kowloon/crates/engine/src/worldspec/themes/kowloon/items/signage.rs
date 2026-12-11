//! Wall boards, projecting blades and shop sign fixtures.
use super::{Arguments, NativeOutput, Values, draw, hardware, on, pen, weathering};
use crate::materialspec::finishes::timber;
use crate::worldspec::themes::kowloon::{fixture::Fixture, signs};
use serde_json::Value;
use superspec_types::{color::srgb, rng::SeededRng};

/// `kowloon/board-sign`: a lettered sheet sign hung from two outriggers, as on the reference shop
/// house. Anchor: the pier line on the wall plane at the board's foot; the board projects
/// `reach` from the wall (or stands at `angle` degrees to it, turning about the vertical axis
/// at its fixing). Parameters: `text` (main lettering, `興隆五金`), `width` (m, 0.94), `height`
/// (m, 3.3), `red` (true: ivory on oxblood; false: oxblood on ivory), `horizontal` (reads left to
/// right, false: top to bottom), `reach` (m of outrigger, 0.8), `angle` (degrees, 0), `age`
/// (0–1, 0.7), `anchor` (m along the board from its left edge to where the outriggers meet the
/// wall, 0), `end` (m along it where they end; default the board's far edge, or its far end at
/// an angle), `seed` (weathering). The board stands between its two outriggers, one under its
/// foot and one over its head, each braced from the wall on the side away from the board, so
/// no steel crosses a lettered face. A `horizontal` board flat to the wall hangs level from one
/// pole with two stays; every fixing is a bolted plate. The steel is bold (4.4 cm outriggers,
/// 1.8 cm tie rods: `SIGN_RAIL`) and the artwork stands centimeters off the face: see
/// `SIGN_ART`.
pub(super) fn board_sign(
    name: &str,
    values: &Values,
    cancelled: &dyn Fn() -> bool,
) -> Result<NativeOutput, String> {
    draw(cancelled, |mesh| {
        draw_board_sign(&mut on(mesh, pen("sign")?)?, name, values, None)
    })
}

/// Draw the ItemSpec sign prop directly into a theme fixture's wall frame.
fn draw_board_sign(
    fixture: &mut Fixture<'_, '_>,
    name: &str,
    values: &Values,
    settings: Option<&signs::panel::Settings>,
) -> Result<(), String> {
    use signs::{
        Construction, Outline, graphics,
        lettering::{Direction, Face},
        panel,
    };
    let mut a = Arguments::new(name, values);
    let text = a.text("text", "興隆五金")?;
    let width = a.number("width", 0.94)?;
    let height = a.number("height", 3.3)?;
    let red = a.boolean("red", true)?;
    let horizontal = a.boolean("horizontal", false)?;
    let reach = a.number("reach", 0.8)?;
    let angle = a.number("angle", 0.)?.to_radians();
    let anchor = a.number("anchor", 0.)?;
    let end_at = a.number("end", width)?;
    let age = a.number("age", 0.7)?;
    // `scheme` names the ground and ink (and overrides `red`); `panels` replaces the lettering
    // by that many coloured squares down (or along) the board, in `panel` and, for its second
    // half, `panel2`; `ties` adds a tie rod from the wall above to each board's far end.
    let scheme = a.optional_text("scheme")?;
    let panels = a.integer("panels", 0, 0..=24)?;
    let panel_colors = [a.color("panel", "#d2a23a")?, a.color("panel2", "#d2a23a")?];
    let ties = a.boolean("ties", true)?;
    // `face`: the lettering face (`kai`, `hei`, `song`, `brush`, `heavy`, `round`, `slim`), or
    // `auto` (the default): `kai`, and the bold `heavy` where the glyphs are under half a
    // meter, whose brushed strokes would be hairlines from across the street.
    const FACES: [&str; 8] = [
        "auto", "kai", "hei", "song", "brush", "heavy", "round", "slim",
    ];
    let face = a.text("face", "auto")?;
    if !FACES.contains(&face.as_str()) {
        return Err(format!("{name}: face must be one of {}.", FACES.join(", ")));
    }
    let style = graphics::style(&a.text("design", "plain")?)?;
    let subtitle = a.text("subtitle", "")?;
    if style.is_some() && panels != 0 {
        return Err(format!("{name}: a trade design requires a lettered board."));
    }
    let key = a.seed()?;
    a.finish()?;
    let scheme = scheme.unwrap_or_else(|| if red { "red" } else { "ivory" }.to_owned());
    let (ground, ink) = match scheme.as_str() {
        "red" => ("#793f32", "#dfcfaa"),
        "ivory" => ("#dfcfaa", "#793f32"),
        "green" => ("#2f5a48", "#e9d9a8"),
        "blue" => ("#2c4a6e", "#e8e2d0"),
        "yellow" => ("#d2a23a", "#4a1d17"),
        "black" => ("#1f1d1b", "#d9b65a"),
        "white" => ("#dcd8cc", "#8a4a2c"),
        _ => {
            return Err(format!(
                "{name}: scheme must be one of red, ivory, green, blue, yellow, black, white."
            ));
        }
    };
    let (ground, ink) = (srgb(ground), srgb(ink));
    let text = if text.is_empty() && panels == 0 {
        signs::copy::invent(
            &mut SeededRng::from_text(&format!("{key}/business")),
            &Default::default(),
        )?
        .name
    } else {
        text
    };
    let face: Face = if face == "auto" {
        style.map_or_else(
            || auto_face(sign_em(width, height, &text, !horizontal)),
            |style| style.face,
        )
    } else {
        serde_json::from_value(Value::String(face)).map_err(|e| format!("{name}: face: {e}"))?
    };
    let hardware = panel::Hardware {
        slot: "metal".into(),
        tint: srgb("#504d3d"),
        weathering: settings.map(|settings| settings.weathering.clone()),
    };
    let default_settings;
    let settings = match settings {
        Some(settings) => settings,
        None => {
            default_settings = sign_settings(&key);
            &default_settings
        }
    };
    let outline = style.map_or(Outline::Rectangle, |style| style.outline);
    let construction = style.map_or(Construction::Sheet, |style| style.construction);
    let depth = style.map_or(0.045, |style| style.depth);
    let half_depth = depth / 2.;
    // Cover the deepest frame or artwork that the clips span.
    let proud = if construction == Construction::Lightbox {
        0.006
    } else {
        0.009
    } * SIGN_ART.lift.min(3.5);
    let root = fixture.pen.clone();
    let (sin, cos) = angle.sin_cos();
    // The board's own frame: its face along the direction `angle` off the wall, its body
    // standing `reach` out from the wall.
    let pen = root.facing([0., reach, 0.], [cos, sin, 0.], [-sin, cos, 0.])?;
    let d = &mut Fixture {
        pen: pen.clone(),
        mesh: fixture.mesh,
        repeats: fixture.repeats,
    };
    panel::draw_styled_art(
        d,
        &panel::Design {
            width,
            height,
            depth,
            construction,
            outline,
            ground,
            border: Some(ink),
            stack: panel::Stack::Down,
            blocks: if panels > 0 {
                vec![]
            } else {
                vec![panel::Block {
                    text: text.clone(),
                    face,
                    direction: if horizontal {
                        Direction::Ltr
                    } else {
                        Direction::Ttb
                    },
                    ink,
                    share: 1.,
                    shadow: None,
                }]
            },
            age,
            phase: SeededRng::from_text(&key).float(0., 100.),
        },
        panel::Sides::Both,
        &hardware,
        settings,
        SIGN_ART,
        style.map(|style| graphics::Artwork {
            style,
            subtitle: &subtitle,
        }),
    )?;
    if panels > 0 {
        // Enamelled squares riveted to both faces, evenly spaced along the board.
        let long = if horizontal { width } else { height };
        let across = if horizontal { height } else { width };
        let pitch = (long - 0.16) / panels as f64;
        let side = (pitch - 0.07).min(across - 0.2).max(0.05);
        for i in 0..panels {
            let centre = long - 0.08 - (i as f64 + 0.5) * pitch;
            let color = panel_colors[usize::from(i * 2 >= panels)];
            let (x, z) = if horizontal {
                (long - centre, across / 2.)
            } else {
                (across / 2., centre)
            };
            d.cuboid(
                "paint",
                [x - side / 2., -depth - proud * 0.7, z - side / 2.],
                [x + side / 2., proud * 0.7, z + side / 2.],
                color,
                "",
            )?;
        }
    }
    d.pen = root;
    if horizontal && angle == 0. {
        // A level board hangs by two straps from one pole, which leaves the wall at
        // `anchor` and turns along the board; one stay from the wall above carries its far
        // end and a second, square to the wall, steadies it.
        let (top, y) = (height + 0.1, reach - half_depth);
        let far = [end_at, y, top];
        d.tube(
            "metal",
            &[[anchor, 0.012, top], [anchor, y, top], far],
            SIGN_RAIL,
            hardware.tint,
            10,
        )?;
        hardware::wall_plate(d, [anchor, top], 0.07, 0.07, hardware.tint)?;
        // The straps grip the board's top edge over its frame, above the lettering.
        let grip = half_depth + proud + 0.006;
        let straps = if outline == Outline::Rectangle {
            [0.1, 0.9]
        } else {
            [0.39, 0.61]
        };
        for share in straps {
            let x = width * share;
            d.cuboid(
                "metal",
                [x - 0.022, y - grip, height - 0.05],
                [x + 0.022, y + grip, top + 0.034],
                hardware.tint,
                "",
            )?;
        }
        if ties {
            let side = if end_at >= anchor { -0.25 } else { 0.25 };
            for fixing in [
                [anchor, top + 0.3 + 0.3 * (end_at - anchor).abs().min(2.)],
                [end_at + side, top + 0.42],
            ] {
                d.tube(
                    "metal",
                    &[[fixing[0], 0.012, fixing[1]], far],
                    SIGN_TIE,
                    hardware.tint,
                    6,
                )?;
                hardware::wall_plate(d, fixing, 0.05, 0.05, hardware.tint)?;
            }
        }
        return Ok(());
    }
    // The board stands between two outriggers, one under its foot and one over its head,
    // in the middle of its depth: no steel crosses either lettered face. Each is braced
    // from the wall on the side away from the board, and clips grip the board's edges.
    let rail = SIGN_RAIL;
    let rails = [(-rail, -1.), (height + rail, 1.)];
    // The middle of the board's depth, behind its face line.
    let middle = [half_depth * sin, -half_depth * cos];
    let (knee, end) = if angle != 0. {
        (
            [anchor + middle[0], reach + middle[1]],
            [width * cos + middle[0], reach + width * sin + middle[1]],
        )
    } else {
        ([anchor, reach - half_depth], [end_at, reach - half_depth])
    };
    // A bolted fixing plate where each outrigger meets the wall.
    for (z, _) in rails {
        hardware::wall_plate(d, [anchor, z], 0.07, 0.09, hardware.tint)?;
    }
    if ties {
        let fixing = [
            anchor,
            0.012,
            height + 0.35 + 0.25 * (end[0] - anchor).abs().min(2.),
        ];
        d.tube(
            "metal",
            &[fixing, [end[0], end[1], height + rail]],
            SIGN_TIE,
            hardware.tint,
            6,
        )?;
        hardware::wall_plate(d, [fixing[0], fixing[2]], 0.05, 0.05, hardware.tint)?;
    }
    for (z, away) in rails {
        d.tube(
            "metal",
            &[
                [anchor, 0.02, z],
                [knee[0], knee[1], z],
                [end[0], end[1], z],
            ],
            rail,
            hardware.tint,
            10,
        )?;
        let (from, to) = if angle != 0. {
            ([anchor + 0.5, 0.02, z + away * 0.25], end)
        } else {
            let brace = if anchor > width / 2. {
                width - 0.05
            } else {
                0.05
            };
            ([anchor, 0.02, z + away * 0.3], [brace, reach - half_depth])
        };
        d.tube(
            "metal",
            &[from, [to[0], to[1], z]],
            SIGN_BRACE,
            hardware.tint,
            8,
        )?;
    }
    // Clips over the frame at the board's foot and head, in the board's own frame.
    let grip = proud + 0.006;
    d.pen = pen;
    let clips = if outline == Outline::Rectangle {
        [0.14, 0.86]
    } else {
        [0.44, 0.56]
    };
    for share in clips {
        let x = width * share;
        for (z0, z1) in [(-rail, 0.05), (height - 0.05, height + rail)] {
            d.cuboid(
                "metal",
                [x - 0.022, -depth - grip, z0],
                [x + 0.022, grip, z1],
                hardware.tint,
                "",
            )?;
        }
    }
    Ok(())
}

/// How the item signs draw their artwork: the frame, border and lettering stand some
/// centimeters off the face (5 mm apart is one depth to a renderer 60 m away, and the board
/// showed through its lettering in diagonal bands), in a border line twice as wide with half
/// as many rust runs, each twice as wide.
const SIGN_ART: signs::panel::Art = signs::panel::Art { lift: 6., line: 2. };
/// The radii of a board sign's outriggers (and a level board's pole), its braces, and its tie
/// rods and stays in meters: 4.4, 3 and 1.8 cm thick.
const SIGN_RAIL: f64 = 0.022;
const SIGN_BRACE: f64 = 0.015;
const SIGN_TIE: f64 = 0.009;

/// The face an `auto` sign letters in for glyphs about `em` m tall: the bold `heavy` only
/// where glyphs are between 0.35 and 0.5 m, large enough that its dense strokes stay open
/// from across the street yet small enough that brushed strokes would thin to hairlines;
/// the brushed `kai` otherwise (on small boards, fascias and plates `heavy` fills in).
fn auto_face(em: f64) -> signs::lettering::Face {
    if (0.35..0.5).contains(&em) {
        signs::lettering::Face::Heavy
    } else {
        signs::lettering::Face::Kai
    }
}

/// About how tall a sheet sign's glyphs are in meters: `text` set down (or along) a
/// `width` by `height` board inside its frame and border.
fn sign_em(width: f64, height: f64, text: &str, down: bool) -> f64 {
    let glyphs = text.chars().filter(|c| !c.is_whitespace()).count().max(1);
    let least = width.min(height);
    let inset = 0.028 + (0.035 * least).max(0.012) + 0.03 * least + 0.012;
    let (along, across) = if down {
        (height, width)
    } else {
        (width, height)
    };
    ((along - 2. * inset) / glyphs as f64).min(across - 2. * inset)
}

/// The Kowloon sign settings: unweathered vertex-colored artwork with atlas lettering.
pub(super) fn sign_settings(key: &str) -> signs::panel::Settings {
    signs::panel::Settings {
        weathering: weathering(key, 0.),
        timber: timber::Settings {
            textured: false,
            ..Default::default()
        },
        lettering: true,
    }
}

/// `kowloon/sign`: a flat shop sign panel with lettered text blocks. Anchor: bottom-centre
/// on the wall plane; the panel stands `depth` proud. Parameters: `width` (m, 2.4),
/// `height` (m, 0.9), `depth` (m, 0.08), `construction` (`sheet` | `lightbox` | `timber` |
/// `enamel` | `tile` | `cloth` | `painted`, `sheet`), `outline` (`rectangle` | `diamond` |
/// `round`, `rectangle`), `ground` (#0d4a3a), `border` (#d9b380), `bordered` (true),
/// `text` (main block; defaults to a seeded business name, "" omits it), `subtitle`
/// (second block; defaults to the seeded English name, "" omits it), `face` (`hei` |
/// `song` | `kai` | `brush` | `heavy` | `round` | `slim`, `kai`), `direction` (`ltr` |
/// `rtl` | `ttb`, `rtl`), `stack` (`down` | `across`, `down`), `ink` (#f0dca0), `shadow`
/// (true), `sides` (`front` | `both`, `front`), `age` (0–1, 0.3), `seed` (copy, phase).
pub(super) fn sign(
    name: &str,
    values: &Values,
    cancelled: &dyn Fn() -> bool,
) -> Result<NativeOutput, String> {
    use signs::{lettering::Face, panel};
    let mut a = Arguments::new(name, values);
    let width = a.number("width", 2.4)?;
    let height = a.number("height", 0.9)?;
    let depth = a.number("depth", 0.08)?;
    let construction = a.choice(
        "construction",
        "sheet",
        &[
            "sheet", "lightbox", "timber", "enamel", "tile", "cloth", "painted",
        ],
    )?;
    let outline = a.choice("outline", "rectangle", &["rectangle", "diamond", "round"])?;
    let ground_color = a.color("ground", "#0d4a3a")?;
    let border = a.color("border", "#d9b380")?;
    let bordered = a.boolean("bordered", true)?;
    // `invent`: an empty `text` takes the seeded business name instead of omitting the block.
    let invent = a.boolean("invent", false)?;
    let text = a
        .optional_text("text")?
        .filter(|text| !(invent && text.is_empty()));
    let subtitle = a.optional_text("subtitle")?;
    // `auto`: `kai`, and the bold `heavy` where the main block's glyphs are under half a meter.
    let face = a.text("face", "kai")?;
    if ![
        "auto", "hei", "song", "kai", "brush", "heavy", "round", "slim",
    ]
    .contains(&face.as_str())
    {
        return Err(format!(
            "{name}: face must be one of auto, hei, song, kai, brush, heavy, round, slim."
        ));
    }
    let direction = a.choice("direction", "rtl", &["ltr", "rtl", "ttb"])?;
    let stack = a.choice("stack", "down", &["down", "across"])?;
    let ink = a.color("ink", "#f0dca0")?;
    let shadow = a.boolean("shadow", true)?;
    let sides = a.choice("sides", "front", &["front", "both"])?;
    let age = a.number("age", 0.3)?;
    let key = a.seed()?;
    a.finish()?;
    let mut rng = SeededRng::from_text(&key);
    let business = signs::copy::invent(&mut rng, &Default::default())?;
    let mut blocks = vec![];
    let main = text.unwrap_or(business.name);
    let face: Face = if face == "auto" {
        let down = direction == signs::lettering::Direction::Ttb;
        auto_face(sign_em(width, height, &main, down))
    } else {
        serde_json::from_value(Value::String(face)).map_err(|e| format!("{name}: face: {e}"))?
    };
    if !main.is_empty() {
        blocks.push(panel::Block {
            text: main,
            face,
            direction,
            ink,
            share: 2.,
            shadow: shadow.then_some([0.04, 0.08, 0.1]),
        });
    }
    let second = subtitle.unwrap_or(business.english);
    if !second.is_empty() {
        blocks.push(panel::Block {
            text: second,
            face: Face::Hei,
            direction: signs::lettering::Direction::Ltr,
            ink,
            share: 1.,
            shadow: None,
        });
    }
    let design = panel::Design {
        width,
        height,
        depth,
        construction,
        outline,
        ground: ground_color,
        border: bordered.then_some(border),
        stack,
        blocks,
        age,
        phase: rng.float(0., 100.),
    };
    let settings = sign_settings(&key);
    draw(cancelled, |mesh| {
        panel::draw_art(
            // As Kowloon's flat signs place them: the panel's face is its local y = 0 and
            // its body lies behind it, so the frame stands proud of the wall.
            &mut on(mesh, pen("sign")?.moved([-width / 2., 0.01 + depth, 0.])?)?,
            &design,
            sides,
            &panel::Hardware {
                slot: "metal".into(),
                tint: [0.25, 0.3, 0.28],
                weathering: None,
            },
            &settings,
            SIGN_ART,
        )
    })
}

/// A projecting sign mount: `blade_sign` or `hung_sign`.
type Mounting = fn(
    &signs::mounts::Site,
    signs::mounts::PierRoom,
    &signs::copy::Business,
    &signs::panel::Settings,
    &mut SeededRng,
) -> Result<Option<signs::mounts::Projected>, String>;

/// Shared body of the projecting sign generators.
fn projecting(
    name: &str,
    values: &Values,
    cancelled: &dyn Fn() -> bool,
    make: Mounting,
) -> Result<NativeOutput, String> {
    let mut a = Arguments::new(name, values);
    let ceiling = a.number("height", 4.6)?;
    let reach = a.number("reach", 1.5)?;
    let room = signs::mounts::PierRoom {
        u: 0.,
        foot: 0.,
        ceiling,
        reach,
    };
    let key = a.seed()?;
    a.finish()?;
    let settings = sign_settings(&key);
    let business = signs::copy::invent(
        &mut SeededRng::from_text(&format!("{key}/business")),
        &Default::default(),
    )?;
    let site = signs::mounts::Site {
        pen: pen("sign")?,
        elevation: 0.,
        key: key.clone(),
        shown: true,
        detail: 1,
        wash: None,
    };
    let mut projected = make(
        &site,
        room,
        &business,
        &settings,
        &mut SeededRng::from_text(&key),
    )?
    .ok_or_else(|| format!("{name}: no sign fits a {ceiling} m pier with {reach} m reach."))?;
    // Bold artwork on rods and flat bars 1.6 times as heavy (stays and hanging rods about
    // 1.9 cm thick), to read from across the street.
    projected.proposal.art = SIGN_ART;
    projected.proposal.gauge = 1.6;
    draw(cancelled, |mesh| {
        projected.proposal.draw(mesh, &|_| 1., &settings)
    })
}

/// `kowloon/blade-sign`: a projecting double-sided blade sign on its outriggers, with
/// seeded business copy and construction. Anchor: the pier line (x = 0) at the foot of the
/// mounting room on the wall plane. Parameters: `height` (m of pier room above the anchor,
/// 4.6), `reach` (m of clear projection, 1.5), `seed`.
pub(super) fn blade_sign(
    name: &str,
    values: &Values,
    cancelled: &dyn Fn() -> bool,
) -> Result<NativeOutput, String> {
    projecting(name, values, cancelled, signs::mounts::blade_sign)
}

/// `kowloon/hung-sign`: a projecting sign hung below a cantilevered arm, with seeded
/// business copy. Anchor and parameters as `kowloon/blade-sign`.
pub(super) fn hung_sign(
    name: &str,
    values: &Values,
    cancelled: &dyn Fn() -> bool,
) -> Result<NativeOutput, String> {
    projecting(name, values, cancelled, signs::mounts::hung_sign)
}
