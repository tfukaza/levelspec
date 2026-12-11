//! Continuous facade fields shared by office and production layouts.
use crate::construction::procedural::{Building, Edge, Furnishing};
use superspec_types::{architecture::V3, diagnostic::Diagnostic};

const GLASS: &str = "office-glass";
pub(super) const ENTRY_HEIGHT: f64 = 2.31;
pub(super) const SILL_HEIGHT: f64 = 0.064;
// Inward distances relative to the authored wall plane. The backing wraps the
// floor edges, and a 9 mm drainage cavity remains behind the 55 mm folded pan.
pub(super) const CASSETTE_BACKING: f64 = -0.013;
const CASSETTE_FRONT: f64 = CASSETTE_BACKING - 0.064;
const PAN_END_CLEARANCE: f64 = 0.0125;
const FOLDED_CASSETTE: &str = "@standard/industrial/folded-cassette.geometry.json";
pub(super) struct Face<'a, 'b, 'theme> {
    building: &'a mut Building<'b, 'theme>,
    pub(super) edge: &'a Edge,
    id: String,
    pub(super) bay_pitch: f64,
    pub(super) pitch: f64,
}
impl<'a, 'b, 'theme> Face<'a, 'b, 'theme> {
    pub(super) fn new(
        building: &'a mut Building<'b, 'theme>,
        edge: &'a Edge,
        bay_pitch: f64,
        pitch: f64,
    ) -> Self {
        Self {
            building,
            edge,
            id: format!("facade/{}/{}", edge.ring, edge.index),
            bay_pitch,
            pitch,
        }
    }
    pub(super) fn block(
        &mut self,
        name: &str,
        x: f64,
        y: f64,
        z: f64,
        width: f64,
        depth: f64,
        height: f64,
        role: &str,
    ) -> Result<(), Diagnostic> {
        if width < 0.001 || height < 0.001 || depth < 0.001 {
            return Ok(());
        }
        self.building.block(
            &format!("{}/{}", self.id, name),
            self.edge,
            [x, y, z],
            [width, depth, height],
            role,
        )
    }

    pub(super) fn volume(mut self, name: &str) -> Self {
        self.id = format!("mass/{name}/{}", self.id);
        self
    }

    pub(super) fn screens_ground_floor(&self, from: f64, to: f64) -> bool {
        self.building.source.boolean("entrance", true) && self.edge.screened(from, to)
    }

    pub(super) fn ceiling_light(
        &mut self,
        name: &str,
        origin: V3,
        size: V3,
        interior: bool,
    ) -> Result<(), Diagnostic> {
        if size.into_iter().any(|dimension| dimension < 0.001) {
            return Ok(());
        }
        self.building.fixture_block(
            &format!("{}/{name}", self.id),
            self.edge,
            origin,
            size,
            "fixture-diffuser",
        )?;
        if interior {
            self.building.furnishing(Furnishing::Fixture);
        }
        Ok(())
    }

    pub(super) fn workstation(
        &mut self,
        name: &str,
        x: f64,
        depth: f64,
        z: f64,
        meeting: bool,
        palette: &str,
    ) -> Result<(), Diagnostic> {
        self.building.item(&format!("{}/{name}", self.id), super::office_interior::WORKSTATION,
            self.edge.at(x, -depth, z), [0.,0.,self.edge.yaw()],
            serde_json::json!({"stations": 2, "stationPitch": 1.36, "meeting":meeting, "palette":palette}))?;
        self.building.furnishing(Furnishing::Furniture);
        Ok(())
    }

    /// The curtain owns the glass. The two leaves and their hardware fit the same pane.
    pub(super) fn glazed_door(
        &mut self,
        name: &str,
        center: f64,
        width: f64,
        [floor, height]: [f64; 2],
        depth: f64,
    ) -> Result<(), Diagnostic> {
        self.building.item(
            &format!("{}/{name}", self.id),
            "@standard/industrial/glazed-entry-frame.geometry.json",
            self.edge.at(center - width / 2., -depth, floor),
            [0., 0., self.edge.yaw()],
            serde_json::json!({"width": width, "height": height}),
        )
    }

    pub(super) fn pressure_cap(
        &mut self,
        name: &str,
        x: f64,
        glass_depth: f64,
        bottom: f64,
        top: f64,
        width: f64,
    ) -> Result<(), Diagnostic> {
        self.glazing_cap(name, [x, glass_depth, bottom], top - bottom, width, 0.)
    }

    fn glazing_cap(
        &mut self,
        name: &str,
        [x, glass_depth, z]: [f64; 3],
        length: f64,
        width: f64,
        tilt: f64,
    ) -> Result<(), Diagnostic> {
        if length < 0.001 {
            return Ok(());
        }
        self.building.item(
            &format!("{}/{name}", self.id),
            "@standard/industrial/pressure-cap.geometry.json",
            self.edge.at(x, -glass_depth, z),
            [0., tilt, self.edge.yaw()],
            serde_json::json!({"length": length, "width": width}),
        )
    }

    pub(super) fn sill(
        &mut self,
        name: &str,
        left: f64,
        right: f64,
        depth: f64,
        floor: f64,
    ) -> Result<(), Diagnostic> {
        self.glazing_cap(
            name,
            [left, depth, floor + SILL_HEIGHT / 2.],
            right - left,
            SILL_HEIGHT,
            90.,
        )
    }

    pub(super) fn column(
        &mut self,
        name: &str,
        origin: [f64; 3],
        size: [f64; 3],
        role: &str,
    ) -> Result<(), Diagnostic> {
        self.building.office_column(
            &format!("{}/{name}", self.id),
            self.edge,
            origin,
            size,
            role,
        )
    }

    pub(super) fn folded_panel(
        &mut self,
        name: &str,
        [x, y, z]: [f64; 3],
        [width, depth, height]: [f64; 3],
        finish: &str,
    ) -> Result<(), Diagnostic> {
        if width < 0.05 || height < 0.05 {
            return Ok(());
        }
        self.building.item(
            &format!("{}/{name}", self.id),
            FOLDED_CASSETTE,
            self.edge.at(x, -y, z),
            [0., 0., self.edge.yaw()],
            serde_json::json!({"width":width, "height":height, "depth":depth, "finish":finish}),
        )
    }

    /// Clip one course of sheet metal against the façade grid at its original bay stations.
    /// The graphite liner directly behind these pans is exposed through the open joints.
    pub(super) fn cassette_course(
        &mut self,
        name: &str,
        from: f64,
        to: f64,
        bottom: f64,
        top: f64,
        origin: f64,
        bay: f64,
    ) -> Result<(), Diagnostic> {
        let first = ((from - origin) / bay).floor() as i64;
        let last = ((to - origin) / bay).ceil() as i64;
        let height = top - bottom - 2. * PAN_END_CLEARANCE;
        if height < 0.05 {
            return Ok(());
        }
        let mut members = Vec::new();
        let mut bounds: Option<[f64; 2]> = None;
        for col in first..last {
            let a = from.max(origin + col as f64 * bay) + 0.022;
            let b = to.min(origin + (col + 1) as f64 * bay) - 0.022;
            if b - a < 0.05 {
                continue;
            }
            let part = format!("{name}-{col}");
            self.folded_panel(
                &part,
                [a, CASSETTE_FRONT, bottom + PAN_END_CLEARANCE],
                [b - a, 0.055, height],
                "silver",
            )?;
            members.push(format!("{}/{}", self.id, part));
            bounds.get_or_insert([a, b])[1] = b;
        }
        let Some([left, right]) = bounds else {
            return Ok(());
        };
        let position = self
            .edge
            .at(left, -CASSETTE_FRONT, bottom + PAN_END_CLEARANCE);
        let rotation = [0., 0., self.edge.yaw()];
        // At 90 m the 44 mm internal joints are about half a pixel at 1080p
        // with a 60 degree vertical FOV. Keep the two ends and course height.
        self.building.course_lod(
            &format!("{}/{name}", self.id),
            &members,
            90.,
            |building, id| {
                building.item(
                    id,
                    FOLDED_CASSETTE,
                    position,
                    rotation,
                    serde_json::json!({
                        "width": right - left, "height": height, "depth": 0.055, "finish": "silver",
                        "detailed": false, "captureDetail": false
                    }),
                )
            },
        )
    }

    pub(super) fn opaque(
        &mut self,
        name: &str,
        x0: f64,
        x1: f64,
        z0: f64,
        z1: f64,
        role: &str,
    ) -> Result<(), Diagnostic> {
        self.block(name, x0, -0.009, z0, x1 - x0, 0.16, z1 - z0, role)
    }

    /// One optically continuous pane strip with fitted vertical pressure joints.
    pub(super) fn glass(
        &mut self,
        name: &str,
        from: f64,
        to: f64,
        z: f64,
        top: f64,
        depth: f64,
        joint: f64,
    ) -> Result<(), Diagnostic> {
        self.glass_at_entry(name, from, to, z, top, depth, joint, false, None)
    }

    pub(super) fn glass_at_entry(
        &mut self,
        name: &str,
        from: f64,
        to: f64,
        z: f64,
        top: f64,
        depth: f64,
        joint: f64,
        base_sill: bool,
        entry: Option<(f64, f64, f64)>,
    ) -> Result<(), Diagnostic> {
        let span = to - from;
        self.block(
            &format!("{name}/pane"),
            from,
            depth,
            z,
            span,
            0.012,
            top - z,
            GLASS,
        )?;
        let mut bottom = z;
        if base_sill {
            if let Some((left, right, _)) = entry {
                self.sill(&format!("{name}/left-sill"), from, left, depth, z)?;
                self.sill(&format!("{name}/right-sill"), right, to, depth, z)?;
            } else {
                self.sill(&format!("{name}/sill"), from, to, depth, z)?;
            }
            bottom += SILL_HEIGHT;
        }
        let bays = (span / self.bay_pitch).round().max(1.) as usize;
        for bay in 1..bays {
            let x = from + span * bay as f64 / bays as f64;
            let bottom = entry
                .filter(|(left, right, _)| x + joint / 2. > *left && x - joint / 2. < *right)
                .map_or(bottom, |(_, _, head)| bottom.max(head));
            self.pressure_cap(&format!("{name}/joint-{bay}"), x, depth, bottom, top, joint)?;
        }
        Ok(())
    }
}

impl Building<'_, '_> {
    pub(super) fn office_column(
        &mut self,
        name: &str,
        edge: &Edge,
        [x, y, z]: [f64; 3],
        [width, depth, height]: [f64; 3],
        role: &str,
    ) -> Result<(), Diagnostic> {
        self.item(
            &format!("{name}/base"),
            "@standard/industrial/column-shoe.geometry.json",
            edge.at(x, -y, z),
            [0., 0., edge.yaw()],
            serde_json::json!({"width": width, "depth": depth}),
        )?;
        // A clipped arris and recessed construction joint remain readable in
        // grazing light. Native sections inherit an AML concrete override.
        let section = |inset: f64| {
            let (a, b) = (x + inset, x + width - inset);
            let (f, r) = (y + inset, y + depth - inset);
            let c = 0.008;
            [
                [a + c, f],
                [b - c, f],
                [b, f + c],
                [b, r - c],
                [b - c, r],
                [a + c, r],
                [a, r - c],
                [a, f + c],
            ]
            .map(|[u, v]| edge.at(u, -v, 0.))
            .to_vec()
        };
        let shaft = self.section_profile(&format!("{name}/profile"), section(0.))?;
        if height <= 1.6 {
            return self.slab(name, &shaft, z + 0.18, height - 0.18, role);
        }
        let recessed = self.section_profile(&format!("{name}/joint-profile"), section(0.006))?;
        self.slab(&format!("{name}/lower"), &shaft, z + 0.18, 1.32, role)?;
        self.slab(
            &format!("{name}/form-joint"),
            &recessed,
            z + 1.50,
            0.014,
            role,
        )?;
        self.slab(name, &shaft, z + 1.514, height - 1.514, role)
    }
}
