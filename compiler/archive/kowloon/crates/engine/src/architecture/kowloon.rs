//! Explicit Kowloon bridge to private physical receiving surfaces and provenance.
use super::build::{PhysicalBuild, PhysicalOutput, RenderSurfaces};
use super::*;
use crate::buildingspec::build::{ItemOutput, ThemeAdapter, VisualOutput};
use crate::worldspec::themes::kowloon::{
    assembly::{Execution, ThemeState},
    cache::Cache,
};
use std::sync::{Mutex, TryLockError};
mod dressing;
mod ground;
mod visual;
mod wall_dressing;
mod windows;

pub(crate) struct Kowloon<'a> {
    execution: Execution<'a>,
    state: ThemeState,
    walls: Vec<wall_dressing::Recipe>,
    ground_plan: Vec<ground::Prepared>,
    wall_plan: Vec<wall_dressing::Job>,
    source: Option<Node>,
}
impl<'a> Kowloon<'a> {
    pub(crate) fn new(
        cache: Option<&'a Mutex<Cache>>,
        workers: usize,
        observe: &'a dyn Fn(&str),
    ) -> Self {
        Self {
            execution: Execution {
                cache,
                workers,
                observe,
            },
            state: ThemeState::default(),
            walls: vec![],
            ground_plan: vec![],
            wall_plan: vec![],
            source: None,
        }
    }

    fn with_city_session<T>(
        &self,
        source: &Node,
        build: impl FnOnce(&mut crate::Session) -> Result<T, Diagnostic>,
    ) -> Result<T, Diagnostic> {
        if let Some(cache) = self.execution.cache {
            let items = cache
                .lock()
                .map_err(|_| source.fail("AML_CITY", "The city cache is unavailable."))?
                .city_items();
            match items.try_lock() {
                Ok(mut session) => return build(&mut session),
                Err(TryLockError::Poisoned(_)) => {
                    return Err(source.fail("AML_CITY", "The city item session is unavailable."));
                }
                // An asset callback can start a new WorldSpec build while this session is borrowed.
                Err(TryLockError::WouldBlock) => (self.execution.observe)("city-items-reentrant"),
            }
        }
        build(
            &mut crate::Session::with_native_generators(64 * 1024 * 1024, self.item_generators())
                .map_err(|error| source.fail("AML_CITY", error))?,
        )
    }
}
impl ThemeAdapter for Kowloon<'_> {
    fn library_images(
        &self,
        document: &superspec_aml::architecture::Document,
        images: &mut std::collections::BTreeSet<String>,
    ) {
        crate::worldspec::themes::kowloon::city::library_images(document, images);
    }

    fn item_generators(
        &self,
    ) -> Option<std::sync::Arc<dyn crate::itemspec::definition::NativeGenerators>> {
        Some(crate::worldspec::themes::kowloon::items::natives())
    }

    fn lot_frontages(
        &self,
        document: &superspec_aml::architecture::Document,
    ) -> BTreeMap<String, Vec<usize>> {
        crate::worldspec::themes::kowloon::lot_frontages(document)
    }

    fn prepare(
        &mut self,
        physical: &PhysicalBuild<'_>,
        materials: &[Material],
    ) -> Result<(), Diagnostic> {
        let compiler = &physical.compiler;
        let floor_dressing = compiler.plan_dressing(materials)?;
        compiler.check_dressing_settings(materials)?;
        let walls = compiler.wall_recipes(materials)?;
        self.source = compiler.dressing_settings().cloned();
        self.state = ThemeState { floor_dressing };
        self.walls = walls;
        self.ground_plan.clear();
        self.wall_plan.clear();
        Ok(())
    }
    fn needs_surfaces(&self) -> bool {
        self.state
            .floor_dressing
            .values()
            .any(|plan| plan.ground.is_some())
    }
    fn plan(
        &mut self,
        physical: &PhysicalBuild<'_>,
        _diagnostics: &mut Vec<Diagnostic>,
        output: &PhysicalOutput,
        render: &RenderSurfaces,
    ) -> Result<(), Diagnostic> {
        (self.execution.observe)("ground-plan");
        self.ground_plan =
            physical
                .compiler
                .plan_ground(&output.product, &render.geometry, &self.state)?;
        Ok(())
    }
    fn render_structure(
        &mut self,
        physical: &mut PhysicalBuild<'_>,
        scene: &mut Scene,
        render: RenderSurfaces,
    ) -> Result<(), Diagnostic> {
        self.wall_plan = physical.compiler.emit_kowloon_render(
            scene,
            render.geometry,
            std::mem::take(&mut self.walls),
            &self.state,
        )?;
        Ok(())
    }
    fn publish(
        &mut self,
        physical: &PhysicalBuild<'_>,
        visuals: &mut VisualOutput<'_>,
    ) -> Result<(), Diagnostic> {
        (self.execution.observe)("ground-render");
        physical.compiler.render_ground(
            visuals,
            std::mem::take(&mut self.ground_plan),
            &self.state,
            &self.execution,
        )?;
        (self.execution.observe)("wall-render");
        physical.compiler.render_walls(
            visuals,
            std::mem::take(&mut self.wall_plan),
            &self.execution,
        )
    }
    fn place_items<'build>(
        &self,
        physical: &'build PhysicalBuild<'_>,
        items: ItemOutput<'build>,
    ) -> Result<ItemOutput<'build>, Diagnostic> {
        use crate::worldspec::themes::kowloon::city as catalog;
        let items = physical.compiler.place_windows(items)?;
        let placements = physical
            .compiler
            .resolution
            .document
            .metadata
            .iter()
            .filter(|node| node.kind == "city")
            .flat_map(|city| &city.children);
        let roads = crate::worldspec::themes::kowloon::StreetLayout::new(placements.clone());
        let mut non_plants = placements
            .clone()
            .filter(|n| !matches!(n.kind.as_str(), "tree" | "shrub"))
            .peekable();
        let mut items = if let Some(&source) = non_plants.peek() {
            self.with_city_session(source, |session| {
                items.place_city(
                    session,
                    non_plants,
                    |node| catalog::request(node, &roads.sides(node)),
                    |node, path| catalog::asset(node, path, |path| physical.compiler.asset(path)),
                    physical.compiler.cancelled,
                )
            })?
        } else {
            items
        };
        catalog::finish(
            &mut items,
            placements,
            physical.compiler.cancelled,
            self.execution.cache,
        )?;
        Ok(items)
    }
    fn fallback_source(&self) -> Option<&Node> {
        self.source.as_ref()
    }
}

impl Compiler<'_> {
    fn emit_kowloon_render(
        &mut self,
        scene: &mut Scene,
        mut by_owner: BTreeMap<u32, Geometry>,
        wall_recipes: Vec<wall_dressing::Recipe>,
        theme: &ThemeState,
    ) -> Result<Vec<wall_dressing::Job>, Diagnostic> {
        self.dress_floors(scene, &mut by_owner, theme)?;
        let walls = self.dress_walls(&mut by_owner, wall_recipes)?;
        self.append_owned(scene, by_owner, false)?;
        Ok(walls)
    }
}
