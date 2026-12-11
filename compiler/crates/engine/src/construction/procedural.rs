//! Core building envelopes and the seam for theme-owned generation.
mod frontage;
mod massing;
use crate::resolve::MAX_EXPANDED_ELEMENTS;
pub(crate) use massing::{MassLobby, MassPlan};
use std::collections::{BTreeMap, BTreeSet};
use superspec_aml::architecture::Document;
use superspec_geometry::{
    math::{add, area, atan2, dot, length, scale, sub},
    profile::MAX_PROFILE_VERTICES,
};
use superspec_types::{
    architecture::{Node, V3, Value},
    diagnostic::Diagnostic,
};

pub(crate) trait Theme {
    fn bind_asset_finish(&self, node: &mut Node, role: &str) -> Result<(), Diagnostic>;
    fn bind_asset_plants(&self, parts: &mut [Node]);
    fn supports_subtheme(&self, name: &str) -> bool;
    fn body_role(&self, subtheme: Option<&str>) -> &'static str;
    fn supports_massing(&self, subtheme: Option<&str>) -> bool;
    fn entry_rank(
        &self,
        source: &Node,
        footprint: &Footprint,
        subtheme: Option<&str>,
        height: f64,
        floors: usize,
    ) -> Option<usize>;
    fn dress(
        &self,
        building: &mut Building<'_, '_>,
        footprint: &Footprint,
        subtheme: Option<&str>,
        height: f64,
        floors: usize,
        plan: Option<&MassPlan>,
    ) -> Result<(), Diagnostic>;
}

pub(super) fn text(value: &str) -> Value {
    Value::Text(value.into())
}

pub(super) fn vector(value: V3) -> Value {
    Value::Vector(value.into())
}

pub(super) fn generated(
    source: &Node,
    kind: &str,
    id: String,
    attributes: impl IntoIterator<Item = (&'static str, Value)>,
) -> Node {
    Node {
        kind: kind.into(),
        id,
        source: source.source.clone(),
        attributes: attributes
            .into_iter()
            .map(|(key, value)| (key.into(), value))
            .collect(),
        children: vec![],
    }
}

pub(super) struct SurveyInputs<'a> {
    pub placements: &'a [superspec_model::instances::Model],
    pub meshes: &'a mut crate::geometry_recipes::imports::MeshCache,
    pub sources: &'a crate::assets::Sources<'a>,
    pub cancelled: &'a dyn Fn() -> bool,
}

pub(super) fn expand(
    document: &mut Document,
    theme: Option<&dyn Theme>,
    office: Option<&dyn Theme>,
    context: Option<SurveyInputs<'_>>,
) -> Result<(), Diagnostic> {
    fn has_building_source(node: &Node, themed: bool) -> bool {
        node.kind == "building"
            || (themed && node.text("subtheme").is_some())
            || node
                .children
                .iter()
                .any(|child| has_building_source(child, themed))
    }
    if !document
        .elements
        .iter()
        .any(|node| has_building_source(node, theme.is_some()))
    {
        return Ok(());
    }

    let mut expansion = Expansion {
        office,
        theme,
        site: frontage::Site::survey(document, theme.is_some(), context)?,
        claimed: BTreeSet::new(),
        materials: BTreeMap::new(),
        profiles: Vec::new(),
        lods: Vec::new(),
        authored_lod_sources: document
            .metadata
            .iter()
            .filter(|node| node.kind == "assembly-lod")
            .filter_map(|node| node.text("covers"))
            .flat_map(str::split_whitespace)
            .map(str::to_owned)
            .collect(),
        remaining: MAX_EXPANDED_ELEMENTS,
    };
    let mut pending = document
        .elements
        .iter()
        .chain(&document.metadata)
        .collect::<Vec<_>>();
    while let Some(node) = pending.pop() {
        expansion.claimed.insert(node.id.clone());
        if !matches!(node.kind.as_str(), "definition" | "building") {
            pending.extend(&node.children);
        }
    }
    // Leave room for the authored elements that will also enter native resolution.
    let mut pending = document.elements.iter().collect::<Vec<_>>();
    while let Some(node) = pending.pop() {
        if node.kind == "building" {
            continue;
        }
        expansion.remaining = expansion.remaining.saturating_sub(1);
        pending.extend(&node.children);
    }
    expansion
        .claimed
        .extend(document.declarations.keys().cloned());

    for node in &mut document.elements {
        expansion.section(node, None, false)?;
    }
    document.declarations.extend(expansion.materials);
    document.metadata.extend(expansion.lods);
    document.declarations.extend(
        expansion
            .profiles
            .into_iter()
            .map(|node| (node.id.clone(), node)),
    );
    Ok(())
}

struct Expansion<'a> {
    office: Option<&'a dyn Theme>,
    theme: Option<&'a dyn Theme>,
    site: frontage::Site,
    claimed: BTreeSet<String>,
    materials: BTreeMap<String, Node>,
    profiles: Vec<Node>,
    lods: Vec<Node>,
    authored_lod_sources: BTreeSet<String>,
    remaining: usize,
}

impl Expansion<'_> {
    fn finish(&mut self, source: &Node, role: &str) -> Result<String, Diagnostic> {
        let id = format!("building-finish/{role}");
        if !self.materials.contains_key(&id) {
            self.claim(source, &id)?;
            let mut finish = generated(source, "material", id.clone(), [("role", text(role))]);
            if self.theme.is_none()
                && source.boolean("construction-office", false)
                && let Some(office) = self.office
            {
                office.bind_asset_finish(&mut finish, role)?;
            }
            self.materials.insert(id.clone(), finish);
        }
        Ok(id)
    }

    fn reserve(&mut self, source: &Node) -> Result<(), Diagnostic> {
        self.remaining = self.remaining.checked_sub(1).ok_or_else(|| {
            source.fail(
                "AML_COMPLEXITY",
                "Element expansion budget exceeded by the building façades.",
            )
        })?;
        Ok(())
    }

    fn claim(&mut self, source: &Node, id: &str) -> Result<(), Diagnostic> {
        if !self.claimed.insert(id.into()) {
            return Err(source.fail(
                "AML_DUPLICATE_ID",
                format!("The generated building ID {id} is in use."),
            ));
        }
        Ok(())
    }

    fn section(
        &mut self,
        node: &mut Node,
        inherited: Option<&str>,
        ancestor_covered: bool,
    ) -> Result<(), Diagnostic> {
        let covered = ancestor_covered || self.authored_lod_sources.contains(&node.id);
        let declared = node.text("subtheme").map(str::to_owned);
        if let Some(name) = declared.as_deref()
            && self
                .theme
                .is_some_and(|theme| !theme.supports_subtheme(name))
        {
            return Err(node.fail("AML_THEME", format!("Unknown building subtheme {name}.")));
        }
        let mut style = declared.as_deref().or(inherited);
        if node.boolean("construction-office", false)
            && !matches!(
                style,
                Some("office" | "office-glass" | "office-metal" | "office-ribbon")
            )
        {
            style = Some("office");
        }
        match node.kind.as_str() {
            "building" => *node = self.building(node, style, covered)?,
            "group" | "assembly" => {
                for child in &mut node.children {
                    self.section(child, style, covered)?;
                }
            }
            _ => {}
        }
        Ok(())
    }

    fn building(
        &mut self,
        source: &Node,
        subtheme: Option<&str>,
        authored_lod: bool,
    ) -> Result<Node, Diagnostic> {
        self.reserve(source)?;
        let mut footprint = Footprint::new(source)?;
        let floors = source.number("floors", 1.) as usize;
        let height = source.number("height", 3.6 * floors as f64);
        if height > 1e7 {
            return Err(source.fail(
                "AML_BUILDING",
                "Building height exceeds the AML coordinate range.",
            ));
        }
        let profile = format!("{}/footprint", source.id);
        self.claim(source, &profile)?;
        self.profiles.push(footprint.profile(source, &profile));
        let theme = if source.boolean("construction-office", false) {
            Some(self.office.ok_or_else(|| {
                source.fail(
                    "AML_CONSTRUCTION",
                    "No industrial office generator is installed.",
                )
            })?)
        } else {
            self.theme
        };
        if let Some(theme) = theme {
            self.site.orient(source, &mut footprint, |foot| {
                if theme.supports_massing(subtheme)
                    && let Ok(Some(plan)) = MassPlan::fit(source, foot, height, floors)
                {
                    let lobby = plan.lobby?;
                    let center = (lobby.start + lobby.end) * 0.5;
                    foot.approach
                        .fit([center, center], 2.08, center, plan.bay)
                        .map(|(rank, _)| rank)
                } else {
                    theme.entry_rank(source, foot, subtheme, height, floors)
                }
            });
        }
        let plan = if theme.is_some_and(|theme| theme.supports_massing(subtheme))
            || (theme.is_none() && matches!(source.text("massing"), Some("split" | "stepped")))
        {
            MassPlan::fit(source, &footprint, height, floors)?
        } else {
            None
        };
        let material = if let Some(explicit) = source.text("material") {
            Some(explicit.to_owned())
        } else if let Some(theme) = theme {
            Some(self.finish(source, theme.body_role(subtheme))?)
        } else {
            None
        };

        let placement = ["label", "frame", "position", "rotation", "scale"]
            .into_iter()
            .filter_map(|name| source.attributes.get(name).cloned().map(|v| (name, v)));
        let assembly = generated(
            source,
            "assembly",
            source.id.clone(),
            placement.chain([("building-role", text("building"))]),
        );
        let standalone = self.theme.is_none() && source.boolean("construction-office", false);
        let mut building = Building {
            source,
            assembly,
            expansion: self,
            body_role: theme.map(|provider| provider.body_role(subtheme)),
            body_count: 0,
            authored_lod,
        };
        if let Some(plan) = &plan {
            for volume in &plan.volumes {
                let id = volume.profile_id(&source.id);
                if volume.first > 0 {
                    building.expansion.claim(source, &id)?;
                    building
                        .expansion
                        .profiles
                        .push(volume.footprint.profile(source, &id));
                } else if let Some(lobby) = plan.lobby {
                    let notch = (
                        footprint.front_edge(),
                        lobby.start + MassLobby::JAMB,
                        lobby.end - MassLobby::JAMB,
                        lobby.glass_depth,
                    );
                    let entry = building.slab_profile(
                        "mass/entry/footprint",
                        &footprint,
                        Some(notch),
                        [],
                    )?;
                    let head = plan.levels[2] - MassLobby::HEAD_LINING;
                    building.body(
                        "body/threshold",
                        &id,
                        0.,
                        MassLobby::FLOOR,
                        material.as_deref(),
                    )?;
                    building.body(
                        "body/base",
                        &entry,
                        MassLobby::FLOOR,
                        head,
                        material.as_deref(),
                    )?;
                    building.body(
                        "body/lintel",
                        &id,
                        head,
                        plan.levels[volume.end],
                        material.as_deref(),
                    )?;
                    continue;
                }
                building.body(
                    &format!("body/{}", volume.name),
                    &id,
                    plan.levels[volume.first],
                    plan.levels[volume.end],
                    material.as_deref(),
                )?;
            }
        } else {
            building.body("body", &profile, 0., height, material.as_deref())?;
        }
        if let Some(theme) = theme {
            theme.dress(
                &mut building,
                &footprint,
                subtheme,
                height,
                floors,
                plan.as_ref(),
            )?;
        }
        if standalone && let Some(theme) = theme {
            theme.bind_asset_plants(&mut building.assembly.children);
        }
        let proxies = source
            .children
            .iter()
            .filter(|node| node.kind == "collision-box");
        if !source.boolean("collidable", true) {
            for part in &mut building.assembly.children {
                part.attributes
                    .insert("collidable".into(), Value::Boolean(false));
            }
        }
        if proxies.clone().next().is_some() {
            building
                .assembly
                .attributes
                .insert("building-collision-override".into(), Value::Boolean(true));
        }
        for proxy in proxies {
            building.expansion.reserve(proxy)?;
            let id = format!("{}/collision/{}", source.id, proxy.id);
            building.expansion.claim(proxy, &id)?;
            let mut part = proxy.clone();
            part.id = id;
            part.kind = "box".into();
            part.attributes
                .insert("visible".into(), Value::Boolean(false));
            part.attributes
                .insert("building-collision-proxy".into(), Value::Boolean(true));
            building.assembly.children.push(part);
        }
        Ok(building.assembly)
    }
}

pub(crate) struct Building<'a, 'theme> {
    pub(super) source: &'a Node,
    assembly: Node,
    expansion: &'a mut Expansion<'theme>,
    body_role: Option<&'static str>,
    body_count: usize,
    authored_lod: bool,
}

impl Building<'_, '_> {
    fn body(
        &mut self,
        name: &str,
        profile: &str,
        base: f64,
        top: f64,
        material: Option<&str>,
    ) -> Result<(), Diagnostic> {
        self.part(
            "extrusion",
            name,
            [
                ("profile", text(profile)),
                ("distance", Value::Number(top - base)),
            ]
            .into_iter()
            .chain((base != 0.).then(|| ("position", vector([0., 0., base]))))
            .chain(material.map(|id| ("material", text(id)))),
        )?;
        self.body_count += 1;
        Ok(())
    }
    /// The closed physical envelope stays authoritative even when the theme builds a hollow display shell.
    pub(super) fn open_envelope(&mut self) {
        for body in &mut self.assembly.children[..self.body_count] {
            body.attributes
                .insert("visible".into(), Value::Boolean(false));
        }
        // Abutting folded panels and slab trims share their exposed edge after native union.
        self.assembly
            .attributes
            .insert("coincident-material".into(), text("retained-face"));
    }

    fn finish(&mut self, role: &str) -> Result<String, Diagnostic> {
        if self.body_role == Some(role)
            && let Some(explicit) = self.source.text("material")
        {
            return Ok(explicit.to_owned());
        }
        self.expansion.finish(self.source, role)
    }

    pub(super) fn block(
        &mut self,
        name: &str,
        edge: &Edge,
        origin: V3,
        size: V3,
        role: &str,
    ) -> Result<(), Diagnostic> {
        self.solid(
            "box",
            name,
            edge.at(origin[0], -origin[1], origin[2]),
            [0., 0., edge.yaw()],
            size,
            role,
        )
    }

    pub(super) fn solid(
        &mut self,
        kind: &str,
        name: &str,
        position: V3,
        rotation: V3,
        size: V3,
        role: &str,
    ) -> Result<(), Diagnostic> {
        let finish = self.finish(role)?;
        self.part(
            kind,
            name,
            [
                ("position", vector(position)),
                ("rotation", vector(rotation)),
                ("width", Value::Number(size[0])),
                ("depth", Value::Number(size[1])),
                ("height", Value::Number(size[2])),
                ("collidable", Value::Boolean(false)),
                ("material", text(&finish)),
            ],
        )
    }

    pub(super) fn physical_block(
        &mut self,
        name: &str,
        edge: &Edge,
        origin: V3,
        size: V3,
        role: &str,
    ) -> Result<(), Diagnostic> {
        self.block(name, edge, origin, size, role)?;
        self.assembly
            .children
            .last_mut()
            .expect("emitted block")
            .attributes
            .insert("collidable".into(), Value::Boolean(true));
        Ok(())
    }

    pub(super) fn fixture_block(
        &mut self,
        name: &str,
        edge: &Edge,
        origin: V3,
        size: V3,
        role: &str,
    ) -> Result<(), Diagnostic> {
        self.block(name, edge, origin, size, role)?;
        self.assembly
            .children
            .last_mut()
            .expect("emitted fixture block")
            .attributes
            .insert("lighting-fixture".into(), text("baked"));
        Ok(())
    }

    pub(super) fn section_profile(
        &mut self,
        name: &str,
        points: Vec<V3>,
    ) -> Result<String, Diagnostic> {
        let id = format!("{}/{name}", self.source.id);
        self.expansion.claim(self.source, &id)?;
        self.expansion.profiles.push(generated(
            self.source,
            "profile",
            id.clone(),
            [("points", Value::Points(points))],
        ));
        Ok(id)
    }

    pub(super) fn slab_profile(
        &mut self,
        name: &str,
        footprint: &Footprint,
        notch: Option<(&Edge, f64, f64, f64)>,
        openings: impl IntoIterator<Item = Vec<V3>>,
    ) -> Result<String, Diagnostic> {
        let id = format!("{}/{name}", self.source.id);
        self.expansion.claim(self.source, &id)?;
        let mut profile = footprint.profile(self.source, &id);
        if let Some((edge, from, to, depth)) = notch {
            let outer = &footprint.rings[0];
            let mut points = outer.clone();
            let mut cut = vec![
                edge.at(from, 0., 0.),
                edge.at(from, -depth, 0.),
                edge.at(to, -depth, 0.),
                edge.at(to, 0., 0.),
            ];
            if outer[edge.index] != edge.start {
                cut.reverse();
            }
            points.splice(edge.index + 1..edge.index + 1, cut);
            profile
                .attributes
                .insert("points".into(), Value::Points(points));
        }
        for points in openings {
            profile.children.push(generated(
                self.source,
                "hole",
                String::new(),
                [("points", Value::Points(points))],
            ));
        }
        self.expansion.profiles.push(profile);
        Ok(id)
    }

    pub(super) fn slab(
        &mut self,
        name: &str,
        profile: &str,
        z: f64,
        thickness: f64,
        role: &str,
    ) -> Result<(), Diagnostic> {
        let finish = self.finish(role)?;
        self.part(
            "extrusion",
            name,
            [
                ("position", vector([0., 0., z])),
                ("profile", text(profile)),
                ("material", text(&finish)),
                ("distance", Value::Number(thickness)),
                ("collidable", Value::Boolean(false)),
            ],
        )
    }

    pub(super) fn part(
        &mut self,
        kind: &str,
        name: &str,
        attributes: impl IntoIterator<Item = (&'static str, Value)>,
    ) -> Result<(), Diagnostic> {
        self.expansion.reserve(self.source)?;
        let id = format!("{}/{name}", self.source.id);
        self.expansion.claim(self.source, &id)?;
        self.assembly
            .children
            .push(generated(self.source, kind, id, attributes));
        Ok(())
    }

    /// Only furnishings opt in to omission at delivery. Structure (even visual
    /// envelope parts backed by hidden collision solids) inherits the assembly.
    pub(super) fn furnishing(&mut self, role: Furnishing) {
        let name = match role {
            Furnishing::Furniture => "interior-furniture",
            Furnishing::Decoration => "interior-decoration",
            Furnishing::Fixture => "interior-fixture",
        };
        self.assembly
            .children
            .last_mut()
            .expect("emitted furnishing")
            .attributes
            .insert("building-role".into(), text(name));
    }

    pub(super) fn item(
        &mut self,
        name: &str,
        entry: &str,
        position: V3,
        rotation: V3,
        parameters: serde_json::Value,
    ) -> Result<(), Diagnostic> {
        self.part(
            "visual-item",
            name,
            [
                ("src", text(entry)),
                ("position", vector(position)),
                ("rotation", vector(rotation)),
                ("parameters", Value::Text(parameters.to_string())),
            ],
        )
    }

    pub(super) fn item_member_lod(
        &mut self,
        item: &str,
        distance: f64,
        member_level: u8,
    ) -> Result<(), Diagnostic> {
        let covered = format!("{}/{item}", self.source.id);
        if self.authored_lod || self.expansion.authored_lod_sources.contains(&covered) {
            return Ok(());
        }
        let id = format!("{covered}/visual-lod");
        self.expansion.claim(self.source, &id)?;
        self.expansion.lods.push(super::visual_lod::member_lod(
            self.source,
            &self.assembly.id,
            id,
            &[covered],
            distance,
            member_level,
        ));
        Ok(())
    }

    /// Replace one uninterrupted run of visual fittings. The physical host and
    /// any other openings, items or explicitly grouped sources keep their owners.
    pub(super) fn course_lod(
        &mut self,
        name: &str,
        members: &[String],
        distance: f64,
        add_item: impl FnOnce(&mut Self, &str) -> Result<(), Diagnostic>,
    ) -> Result<(), Diagnostic> {
        let covered = members
            .iter()
            .map(|member| format!("{}/{member}", self.source.id))
            .collect::<Vec<_>>();
        if self.authored_lod
            || covered.len() < 2
            || covered
                .iter()
                .any(|id| self.expansion.authored_lod_sources.contains(id))
        {
            return Ok(());
        }
        let id = format!("{}/{name}/visual-lod", self.source.id);
        self.expansion.claim(self.source, &id)?;
        add_item(self, &format!("{name}/distant"))?;
        let replacement = self
            .assembly
            .children
            .last_mut()
            .expect("added course replacement");
        replacement
            .attributes
            .insert("baked-lighting".into(), text("probes"));
        let part = text(&replacement.id);
        let mut group = generated(
            self.source,
            "assembly-lod",
            id,
            [
                ("host", text(&self.source.id)),
                ("covers", text(&covered.join(" "))),
            ],
        );
        let level = generated(
            self.source,
            "lod",
            String::new(),
            [("distance", Value::Number(distance)), ("parts", part)],
        );
        superspec_aml::architecture::validate_assembly_lod(&level)?;
        group.children.push(level);
        superspec_aml::architecture::validate_assembly_lod(&group)?;
        self.expansion.lods.push(group);
        Ok(())
    }
}

pub(super) enum Furnishing {
    Furniture,
    Decoration,
    Fixture,
}

fn plan_points(node: &Node, key: &str) -> Option<Vec<V3>> {
    let Value::PlanPoints(points) = node.attributes.get(key)? else {
        return None;
    };
    Some(points.iter().map(|&[x, y]| [x, y, 0.]).collect())
}

#[derive(Clone)]
pub(crate) struct Footprint {
    rings: Vec<Vec<V3>>,
    pub(super) edges: Vec<Edge>,
    pub(super) front: usize,
    pub(super) approach: frontage::Approach,
}

impl Footprint {
    #[cfg(test)]
    pub(super) fn contains_xy(&self, point: V3) -> bool {
        use superspec_geometry::math::inside;
        inside(point, &self.rings[0]) && !self.rings[1..].iter().any(|hole| inside(point, hole))
    }
    pub(super) fn front_edge(&self) -> &Edge {
        // The outer ring is first; its logical edge indices stay in authored order.
        &self.edges[self.front]
    }

    /// A local facade needs room behind it to enclose a hollow shell. Sample several
    /// stations so a courtyard close to one end need not suppress the whole frontage.
    pub(super) fn has_frontage_depth(&self, minimum: f64) -> bool {
        let front = self.front_edge();
        let inward = front.inward_segments(&self.edges);
        (1..=4).any(|i| {
            let center = front.span * f64::from(i) / 5.;
            Edge::strip_depth(center - 0.04, center + 0.04, &inward) >= minimum
        })
    }

    pub(super) fn remaining_profile_vertices(&self) -> usize {
        MAX_PROFILE_VERTICES - self.edges.len()
    }

    fn new(source: &Node) -> Result<Self, Diagnostic> {
        let outer = plan_points(source, "footprint").unwrap_or_else(|| {
            let (w, d) = (source.number("width", 0.), source.number("depth", 0.));
            vec![[0., 0., 0.], [w, 0., 0.], [w, d, 0.], [0., d, 0.]]
        });
        let holes: Vec<_> = source
            .children
            .iter()
            .filter(|node| node.kind == "hole")
            .collect();
        let rings = std::iter::once(outer)
            .chain(holes.iter().filter_map(|hole| plan_points(hole, "points")))
            .collect::<Vec<_>>();
        if rings.iter().map(Vec::len).sum::<usize>() > MAX_PROFILE_VERTICES {
            return Err(source.fail(
                "AML_COMPLEXITY",
                "Building footprint exceeds the profile vertex budget.",
            ));
        }
        for (ring, points) in rings.iter().enumerate() {
            if area(points).abs() < 1e-12 {
                let owner = if ring == 0 { source } else { holes[ring - 1] };
                return Err(owner.fail(
                    "AML_PROFILE",
                    "Building footprint loops must enclose nonzero area.",
                ));
            }
        }
        let mut footprint = Self::from_rings(rings);
        if let Some(index) = source.optional_number("front-edge") {
            footprint.front = index as usize;
        }
        Ok(footprint)
    }

    fn from_rings(rings: Vec<Vec<V3>>) -> Self {
        let mut edges = Vec::new();
        let mut front = 0;
        let mut longest = 0.;
        for (ring, points) in rings.iter().enumerate() {
            let signed_area = area(points);
            // Keep the authored edge index even when the loop's winding is reversed.
            let reverse = (signed_area < 0.) == (ring == 0);
            for (index, (&a, &b)) in points.iter().zip(points.iter().cycle().skip(1)).enumerate() {
                let (start, end) = if reverse { (b, a) } else { (a, b) };
                let direction = sub(end, start);
                let span = length(direction);
                let along = scale(direction, span.recip());
                let outward = [along[1], -along[0], 0.];
                if ring == 0 && span > longest {
                    longest = span;
                    front = index;
                }
                edges.push(Edge {
                    ring,
                    index,
                    start,
                    end,
                    screen: vec![],
                    along,
                    outward,
                    span,
                });
            }
        }
        Self {
            rings,
            approach: frontage::Approach::open(longest),
            edges,
            front,
        }
    }

    fn profile(&self, source: &Node, id: &str) -> Node {
        let mut profile = generated(
            source,
            "profile",
            id.into(),
            [("points", Value::Points(self.rings[0].clone()))],
        );
        profile.children = self.rings[1..]
            .iter()
            .enumerate()
            .map(|(index, points)| {
                generated(
                    source
                        .children
                        .get(index)
                        .filter(|hole| plan_points(hole, "points").as_ref() == Some(points))
                        .unwrap_or(source),
                    "hole",
                    String::new(),
                    [("points", Value::Points(points.clone()))],
                )
            })
            .collect();
        profile
    }
}

#[derive(Clone)]
pub(super) struct Edge {
    pub(super) ring: usize,
    pub(super) index: usize,
    pub(super) start: V3,
    pub(super) end: V3,
    screen: Vec<[f64; 2]>,
    along: V3,
    outward: V3,
    pub(super) span: f64,
}

impl Edge {
    pub(super) fn screened(&self, from: f64, to: f64) -> bool {
        self.screen
            .iter()
            .any(|[a, b]| b.min(to) - a.max(from) > 0.24)
    }

    pub(super) fn station(&self, point: V3) -> f64 {
        dot(sub(point, self.start), self.along)
    }
    pub(super) fn faces_away_from(&self, other: &Self) -> bool {
        dot(self.outward, other.outward) < -0.55
    }

    pub(super) fn at(&self, along: f64, outward: f64, elevation: f64) -> V3 {
        let [x, y, _] = add(
            add(self.start, scale(self.along, along)),
            scale(self.outward, outward),
        );
        [x, y, elevation]
    }

    pub(super) fn yaw(&self) -> f64 {
        atan2(self.along[1], self.along[0]) * (180. / std::f64::consts::PI)
    }

    /// Project nearby boundaries into facade coordinates once per edge.
    pub(super) fn outward_segments(&self, edges: &[Self]) -> Vec<[[f64; 2]; 2]> {
        self.segments(edges, 1.)
    }

    pub(super) fn inward_segments(&self, edges: &[Self]) -> Vec<[[f64; 2]; 2]> {
        self.segments(edges, -1.)
    }

    fn segments(&self, edges: &[Self], side: f64) -> Vec<[[f64; 2]; 2]> {
        let local = |p| {
            let delta = sub(p, self.start);
            [dot(delta, self.along), side * dot(delta, self.outward)]
        };
        edges
            .iter()
            .filter(|other| !std::ptr::eq(*other, self))
            .filter_map(|other| {
                let (mut a, mut b) = (local(other.start), local(other.end));
                if a[0] > b[0] {
                    std::mem::swap(&mut a, &mut b);
                }
                (b[0] > 0. && a[0] < self.span && a[1].max(b[1]) > 1e-8).then_some([a, b])
            })
            .collect()
    }

    /// Half the clear distance across an edge's facade strip gives facing bays room to coexist.
    pub(super) fn clear_depth(from: f64, to: f64, obstacles: &[[[f64; 2]; 2]]) -> f64 {
        Self::strip_depth(from, to, obstacles) * 0.5
    }

    pub(super) fn strip_depth(from: f64, to: f64, obstacles: &[[[f64; 2]; 2]]) -> f64 {
        let mut depth = f64::INFINITY;
        for &[mut a, mut b] in obstacles {
            if b[0] < from || a[0] > to {
                continue;
            }
            if b[0] - a[0] > 1e-9 {
                let at = |x| a[1] + (b[1] - a[1]) * ((x - a[0]) / (b[0] - a[0]));
                let clipped = [at(from.max(a[0])), at(to.min(b[0]))];
                a[1] = clipped[0];
                b[1] = clipped[1];
            }
            if a[1].max(b[1]) > 1e-8 {
                depth = depth.min(a[1].min(b[1]).max(0.));
            }
        }
        depth
    }
}
