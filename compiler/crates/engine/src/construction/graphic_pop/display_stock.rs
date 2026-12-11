//! Fit a small catalog of period objects within the illuminated casework openings.
mod showroom;

use super::lamp_palette::LampPalette;
use super::{FitZone, InteriorOutput, LAVA_LAMP, Mount, Value, text, vector};
use crate::geometry_recipes::definition::PreparedItem;
use superspec_geometry::math::{cos, sin};

#[derive(Clone, Copy)]
struct Product {
    asset: &'static str,
    parameters: &'static str,
    // Envelope from the catalog's native export, rounded outwards in metres.
    half_plan: [f64; 2],
    height: f64,
    scale: f64,
}

impl Product {
    fn half_extent(self, yaw: f64) -> [f64; 2] {
        let [x, y] = self.half_plan.map(|size| size * self.scale);
        let angle = yaw.to_radians();
        let cos = cos(angle).abs();
        let sin = sin(angle).abs();
        [x * cos + y * sin, y * cos + x * sin]
    }
}

#[derive(Clone, Copy)]
struct Stock {
    product: Product,
    seat: [f64; 3],
    yaw: f64,
}

const AQUA_CASES: Product = Product {
    asset: "@standard/tokyo-y2k/furniture/media-jewel-case-display.geometry.json",
    parameters: r##"{"caseTint":"#3c657b","coverTint":"#8eb7ba"}"##,
    half_plan: [0.156, 0.046],
    height: 0.139,
    scale: 1.,
};
const ROSE_CASES: Product = Product {
    parameters: r##"{"caseTint":"#778093","coverTint":"#cba0a5","foilTint":"#b4b8be"}"##,
    ..AQUA_CASES
};
const VASE: Product = Product {
    asset: "@standard/tokyo-y2k/sculpted-white/reception-ceramic.geometry.json",
    parameters: r##"{"glazeTint":"#528e9d"}"##,
    half_plan: [0.099, 0.096],
    height: 0.154,
    scale: 1.,
};
const SMALL_VASE: Product = Product {
    parameters: r##"{"glazeTint":"#af7975"}"##,
    scale: 0.66,
    ..VASE
};
const LAMP: Product = Product {
    asset: LAVA_LAMP,
    parameters: "{}",
    half_plan: [0.035, 0.035],
    height: 0.273,
    scale: 1.,
};
const PLAYER: Product = Product {
    asset: "@standard/tokyo-y2k/furniture/portable-disc-player.geometry.json",
    parameters: r##"{"shellTint":"#4b7891","lidTint":"#c2cad1","accentTint":"#a3c7c8"}"##,
    half_plan: [0.088, 0.081],
    height: 0.035,
    scale: 1.,
};
const BOOKS: Product = Product {
    asset: "@standard/tokyo-y2k/sculpted-white/reception-publications.geometry.json",
    parameters: r##"{"coverTint":"#8a5866","underCoverTint":"#999fb1"}"##,
    half_plan: [0.112, 0.145],
    height: 0.040,
    scale: 1.,
};
const COMPACT_CRT: Product = Product {
    asset: "@standard/tokyo-y2k/furniture/translucent-crt.geometry.json",
    parameters: r##"{"cabinetTint":"#2e738c","bezelTint":"#d8e4e9","screen":"Active"}"##,
    half_plan: [0.194, 0.224],
    height: 0.402,
    scale: 0.72,
};
const SHOWCASE_MONITOR: Product = Product {
    asset: "@standard/tokyo-y2k/media-lounge/wall-crt.geometry.json",
    parameters: r##"{"trimTint":"#b2bfc8","program":"Signal"}"##,
    half_plan: [0.341, 0.038],
    height: 0.526,
    scale: 0.68,
};

#[derive(Clone, Copy)]
struct Shelf {
    center: f64,
    width: f64,
    front: f64,
    depth: f64,
    bottom: f64,
    height: f64,
}

impl Shelf {
    fn seat(self, product: Product, across: f64, depth: f64, yaw: f64) -> Option<[f64; 3]> {
        let [half_width, half_depth] = product.half_extent(yaw);
        let side = half_width + 0.010;
        let behind = half_depth + 0.008;
        let side_clearance = self.width * 0.5 - side;
        (side_clearance >= 0.
            && self.depth >= behind * 2.
            && self.height >= product.height * product.scale + 0.018)
            .then(|| {
                [
                    self.center + across.clamp(-side_clearance, side_clearance),
                    self.front + (depth * self.depth).clamp(behind, self.depth - behind),
                    self.bottom + 0.0005,
                ]
            })
    }

    fn stock(self, product: Product, across: f64, depth: f64, yaw: f64) -> Option<Stock> {
        self.seat(product, across, depth, yaw)
            .map(|seat| Stock { product, seat, yaw })
    }

    fn lamp(self, occupied: &[Stock]) -> Option<Stock> {
        'scales: for scale in [1., 0.82, 0.64] {
            let product = Product { scale, ..LAMP };
            let [x, y] = product.half_extent(0.);
            for depth in [0.26, 0.] {
                for across in [0., -0.36, 0.36, -0.18, 0.18, -0.5, 0.5] {
                    let Some(lamp) = self.stock(product, across * self.width, depth, 0.) else {
                        continue 'scales;
                    };
                    if occupied.iter().all(|stock| {
                        let [width, depth] = stock.product.half_extent(stock.yaw);
                        (lamp.seat[0] - stock.seat[0]).abs() >= x + width + 0.006
                            || lamp.seat[1] + y + 0.006 <= stock.seat[1] - depth
                    }) {
                        return Some(lamp);
                    }
                }
            }
        }
        None
    }
}

struct Display<'a, 'source> {
    output: &'a mut InteriorOutput,
    zone: &'a FitZone<'source>,
    name: &'a str,
    mount: Mount,
    lamp_palette: LampPalette,
}

impl Display<'_, '_> {
    fn add(&mut self, slot: &str, product: Product, position: [f64; 3], yaw: f64) {
        let id = format!("{}-stock-{slot}", self.name);
        let lamp_parameters =
            (product.asset == LAVA_LAMP).then(|| self.lamp_palette.next().to_string());
        self.output.add(
            self.zone.source,
            "visual-item",
            &id,
            [
                ("src", text(product.asset)),
                (
                    "position",
                    vector(self.mount.point(position, self.zone.floor)),
                ),
                ("rotation", vector([0., 0., self.mount.yaw() + yaw])),
                // The cabinet may be reflected to reach its corner. Preserve the
                // lettering and handed controls on every item displayed inside it.
                ("scale", vector([product.scale; 3])),
                (
                    "parameters",
                    text(lamp_parameters.as_deref().unwrap_or(product.parameters)),
                ),
                ("baked-lighting", text("probes")),
                ("building-shared-item", Value::Boolean(product.scale == 1.)),
                ("building-role", text("casework-display-stock")),
            ],
        );
    }

    fn cubby(&mut self, shelf: Shelf, column: usize, row: usize, columns: usize, bank: bool) {
        let slot = format!("cubby-{column}-{row}");
        let yaw = (column % 3) as f64 * 4. - 4.;
        let across = (row % 3) as f64 * 0.025 - 0.025;
        let stock = crt_cubby(column, row, columns, bank)
            .then(|| shelf.stock(COMPACT_CRT, 0., 0.52, 0.))
            .flatten()
            .or_else(|| {
                let product = cubby_product(column, row, bank)?;
                shelf
                    .stock(product, across, 0.48, yaw)
                    .or_else(|| shelf.stock(SMALL_VASE, across, 0.48, 0.))
            });
        let beside = shelf.lamp(stock.as_slice());
        let lamp = beside.or_else(|| shelf.lamp(&[]));
        if let Some(lamp) = lamp {
            self.add(
                &format!("{slot}-lava-lamp"),
                lamp.product,
                lamp.seat,
                lamp.yaw,
            );
        }
        if let Some(stock) = stock.filter(|_| beside.is_some() || lamp.is_none()) {
            self.add(&slot, stock.product, stock.seat, stock.yaw);
        }
    }

    fn showcase(&mut self, shelf: Shelf, row: usize) {
        if self.zone.klali_showcase && showroom::place(self, shelf, row) {
            return;
        }
        let mut occupied = Vec::with_capacity(3);
        let [left, right] = if row % 2 == 0 {
            [AQUA_CASES, ROSE_CASES]
        } else {
            [ROSE_CASES, AQUA_CASES]
        };
        for (index, (product, across, angle)) in [(left, -0.32, -5.), (right, 0.32, 5.)]
            .into_iter()
            .enumerate()
        {
            if let Some(stock) = shelf.stock(product, shelf.width * across, 0.44, angle) {
                self.add(
                    &format!("showcase-{row}-{index}"),
                    product,
                    stock.seat,
                    angle,
                );
                occupied.push(stock);
            }
        }
        if row == 1 && showcase_monitor_fits(shelf) {
            // This shallower CRT mounts directly to the inset showcase backer.
            let monitor = Stock {
                product: SHOWCASE_MONITOR,
                seat: [
                    shelf.center,
                    shelf.front + shelf.depth - 0.002,
                    shelf.bottom + shelf.height * 0.5,
                ],
                yaw: 0.,
            };
            self.add(
                &format!("showcase-{row}-monitor"),
                monitor.product,
                monitor.seat,
                monitor.yaw,
            );
            occupied.push(monitor);
        } else if let Some(stock) = shelf.stock(SMALL_VASE, 0., 0.54, 0.) {
            self.add(
                &format!("showcase-{row}-center"),
                stock.product,
                stock.seat,
                stock.yaw,
            );
            occupied.push(stock);
        }
        if let Some(lamp) = shelf.lamp(&occupied) {
            self.add(
                &format!("showcase-{row}-lava-lamp"),
                lamp.product,
                lamp.seat,
                lamp.yaw,
            );
        }
    }
}

fn showcase_monitor_fits(shelf: Shelf) -> bool {
    // Keep the mounted screen between the two angled jewel-case displays. The
    // monitor's front can extend into their depth on shallow display shelves.
    shelf.width >= 1.28
        && shelf.height >= SHOWCASE_MONITOR.height * SHOWCASE_MONITOR.scale + 0.02
        && shelf.depth >= 0.09
}

fn crt_cubby(column: usize, row: usize, columns: usize, bank: bool) -> bool {
    bank && row == 2 && (column == 1 || column + 2 == columns)
}

fn cubby_product(column: usize, row: usize, bank: bool) -> Option<Product> {
    // Break up long rows with color and rounded silhouettes.
    let phase = if bank { 0 } else { 3 };
    Some(match (column + row * 3 + phase) % 8 {
        0 => AQUA_CASES,
        1 if row < 3 => PLAYER,
        2 => VASE,
        4 => ROSE_CASES,
        5 if row < 2 => BOOKS,
        7 if row == 3 => SMALL_VASE,
        _ => return None,
    })
}

pub(super) fn place(
    output: &mut InteriorOutput,
    zone: &FitZone<'_>,
    name: &str,
    mount: Mount,
    prepared: &PreparedItem,
) {
    let mut display = Display {
        output,
        zone,
        name,
        mount,
        lamp_palette: LampPalette::new(&zone.source.id, name),
    };
    let dimensions = &prepared.derived;
    let bank = dimensions.contains_key("clearColumn");
    let (width, front, depth, height) = if bank {
        (
            dimensions["clearColumn"],
            dimensions["rackIn"],
            dimensions["clearShelfDepth"],
            dimensions["clearTier"],
        )
    } else {
        (
            dimensions["bayWidth"],
            0.003,
            dimensions["depth"] - 0.020,
            dimensions["bayHeight"],
        )
    };
    let columns = if bank {
        dimensions["columns"] as usize
    } else {
        prepared.parameters["columns"].as_f64().unwrap_or(0.) as usize
    };

    // Open cubbies carry a downlight attachment. A closed door or wide display
    // row uses a different attachment family and never receives this stock.
    let cubbies = prepared.attachments().iter().filter_map(|mount| {
        let (column, row) = mount
            .name
            .strip_prefix("cubby-downlight-")?
            .strip_suffix("/shelf-underside")?
            .split_once('-')?;
        let [center, _, underside] = mount.position;
        Some((
            column.parse::<usize>().ok()?,
            row.parse::<usize>().ok()?,
            Shelf {
                center,
                width,
                front,
                depth,
                bottom: underside - height,
                height,
            },
        ))
    });
    for (column, row, shelf) in cubbies {
        display.cubby(shelf, column, row, columns, bank);
    }

    if dimensions.get("focusedShowcase") == Some(&1.) {
        let width = dimensions["wideOpeningWidth"];
        let center = dimensions["wideOpeningStart"] + width * 0.5;
        let depth = prepared.parameters["showcaseDepth"].as_f64().unwrap_or(0.);
        for row in 0..(dimensions["wideLastRow"] - dimensions["wideRow"]) as usize {
            let bottom = dimensions["wideOpeningBottom"] + row as f64 * dimensions["tierPitch"];
            display.showcase(
                Shelf {
                    center,
                    width,
                    front,
                    depth,
                    bottom,
                    height,
                },
                row,
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stock_respects_depth_width_height_and_shelf_contact() {
        let shelf = Shelf {
            center: 1.8,
            width: 0.39,
            front: 0.045,
            depth: 0.355,
            bottom: 0.552,
            height: 0.398,
        };
        let [x, y, z] = shelf
            .seat(COMPACT_CRT, 0., 0.5, 0.)
            .expect("CRT fits the minimum bank bay");
        assert_eq!(x, 1.8);
        assert!(y - 0.224 * 0.72 > 0.045);
        assert!(y + 0.224 * 0.72 < 0.400);
        assert!((z - 0.5525).abs() < 1e-9);

        let shallow = Shelf {
            width: 1.50,
            depth: 0.16,
            ..shelf
        };
        assert!(shallow.seat(COMPACT_CRT, 0., 0.5, 0.).is_none());
        assert!(shallow.seat(AQUA_CASES, 0.48, 0.44, 5.).is_some());
        let lamp = shallow.seat(LAMP, 0., 0.34, 0.).unwrap();
        assert!(lamp[1] - LAMP.half_plan[1] >= shallow.front + 0.008 - 1e-9);
        assert!((lamp[2] - shallow.bottom - 0.0005).abs() < 1e-9);
        assert!(
            Shelf {
                height: 0.28,
                ..shallow
            }
            .seat(LAMP, 0., 0.34, 0.)
            .is_none()
        );
        assert!(showcase_monitor_fits(shallow));
        assert!(!showcase_monitor_fits(Shelf {
            width: 1.20,
            ..shallow
        }));

        let narrow_return = Shelf {
            width: 0.267,
            ..shelf
        };
        assert!(narrow_return.seat(AQUA_CASES, 0., 0.5, 4.).is_none());
        assert!(narrow_return.seat(SMALL_VASE, 0., 0.5, 0.).is_some());
        assert!(
            Shelf {
                height: 0.10,
                ..shelf
            }
            .seat(VASE, 0., 0.5, 0.)
            .is_none()
        );
    }

    #[test]
    fn lamps_use_the_front_clearance_and_scale_to_low_cubbies() {
        let shelf = Shelf {
            center: 0.,
            width: 0.36,
            front: 0.,
            depth: 0.35,
            bottom: 0.6,
            height: 0.44,
        };
        let cases = shelf.stock(AQUA_CASES, 0., 0.48, 0.).unwrap();
        let lamp = shelf.lamp(&[cases]).unwrap();
        assert_eq!(lamp.product.scale, 1.);
        assert!(
            lamp.seat[1] + LAMP.half_plan[1] + 0.006 <= cases.seat[1] - AQUA_CASES.half_plan[1]
        );
        let low = Shelf {
            height: 0.25,
            ..shelf
        };
        assert_eq!(low.lamp(&[]).unwrap().product.scale, 0.82);
    }
}
