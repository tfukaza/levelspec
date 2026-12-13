//! Typed stages over private physical lowering and its receiving-surface adapters.
use super::*;

pub(crate) struct PhysicalBuild<'a> {
    pub(super) compiler: Compiler<'a>,
    assembly_lods: super::assembly_lod::AssemblyLods,
}
pub(crate) struct PhysicalOutput {
    pub(super) product: Product,
}
pub(crate) struct RenderSurfaces {
    pub(super) geometry: BTreeMap<u32, Geometry>,
}
impl<'a> PhysicalBuild<'a> {
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn new(
        prepared: crate::source::PreparedDocument,
        revision: u32,
        assets: crate::assets::Sources<'a>,
        meshes: crate::geometry_recipes::imports::MeshCache,
        validate_image: &'a dyn Fn(
            &[u8],
        )
            -> Result<crate::assets::image_admission::ImageInfo, String>,
        cancelled: &'a (dyn Fn() -> bool + Sync),
    ) -> Result<(Self, Scene), Diagnostic> {
        let resolution = Resolution::new(prepared.document)?;
        let assembly_lods = super::assembly_lod::AssemblyLods::resolve(&resolution)?;
        let window_openings = windows::opening_references(&resolution)?;
        let compiler = Compiler {
            cancelled,
            validate_image,
            assets,
            meshes,
            resolution,
            cache: BTreeMap::new(),
            pending: BTreeSet::new(),
            surfaces: BTreeMap::new(),
            floors: BTreeMap::new(),
            water: BTreeMap::new(),
            floor_thickness: BTreeMap::new(),
            wall_paths: BTreeMap::new(),
            wall_offsets: BTreeMap::new(),
            wall_silhouettes: BTreeMap::new(),
            window_openings,
            window_fits: BTreeMap::new(),
            foliage_collision: BTreeMap::new(),
            geometry_collision: Default::default(),
            flights: BTreeMap::new(),
            volumes: vec![],
            authored: vec![],
            incidents: vec![],
            generated_triangles: 0,
            paint_work: 0,
            paint_searches: 0,
        };
        let mut scene = Scene::empty(revision, "superspec-rust-architecture-v1");
        scene.manifest.id = compiler.resolution.document.root.id.clone();
        scene.manifest.name = compiler
            .resolution
            .document
            .root
            .string("name", &scene.manifest.id);
        scene.manifest.materials = compiler.materials()?;
        Ok((
            Self {
                compiler,
                assembly_lods,
            },
            scene,
        ))
    }
    pub(crate) fn install_assembly_lods(&self, scene: &mut Scene) -> Result<(), Diagnostic> {
        self.assembly_lods.install(scene)
    }
    pub(crate) fn is_assembly_lod_replacement(&self, id: &str) -> bool {
        self.assembly_lods.is_replacement(id)
    }

    pub(crate) fn world_space_lod_owners(&self) -> BTreeSet<String> {
        self.assembly_lods.world_space_owners()
    }
    pub(crate) fn is_terminal_assembly_replacement(&self, id: &str) -> bool {
        self.assembly_lods.is_terminal_replacement(id)
    }
    pub(crate) fn validate_relationships(&self) -> Result<(), Diagnostic> {
        self.compiler.validate_relationships()
    }
    pub(crate) fn lower(
        &mut self,
        scene: &mut Scene,
        foliage_collision: BTreeMap<String, CollisionBox>,
    ) -> Result<PhysicalOutput, Diagnostic> {
        self.compiler.foliage_collision = foliage_collision;
        let mut output = Product::default();
        for root in self.compiler.resolution.roots.clone() {
            if (self.compiler.cancelled)() {
                return Err(self.root().fail("CANCELLED", "Compilation cancelled."));
            }
            let product = self.compiler.build(root)?;
            output.solids.extend(product.solids);
            output.render.extend(product.render);
            output.patches.extend(product.patches);
        }
        self.compiler
            .emit_collision(scene, &output.solids, &output.patches)?;
        Ok(PhysicalOutput { product: output })
    }
    pub(crate) fn validate_structure(&self, output: &PhysicalOutput) -> Result<(), Diagnostic> {
        self.compiler.validate_structure(&output.product)
    }
    pub(crate) fn surfaces(
        &mut self,
        output: &PhysicalOutput,
        needed: bool,
    ) -> Result<RenderSurfaces, Diagnostic> {
        let geometry = if needed {
            let (geometry, wall_faces) =
                materials::owned_paint_geometry(&output.product.render, &output.product.patches);
            self.compiler.paint(geometry, &wall_faces)?
        } else {
            BTreeMap::new()
        };
        Ok(RenderSurfaces { geometry })
    }
    pub(crate) fn retain_solids(
        &mut self,
        scene: &mut Scene,
        output: &PhysicalOutput,
    ) -> Result<(), Diagnostic> {
        scene.export_solids = self.compiler.export_solids(&output.product)?;
        Ok(())
    }
    pub(crate) fn render_structure(
        &mut self,
        scene: &mut Scene,
        render: RenderSurfaces,
    ) -> Result<(), Diagnostic> {
        self.compiler.append_owned(scene, render.geometry, false)
    }
    pub(crate) fn context(&self, output: &PhysicalOutput) -> Result<Context, Diagnostic> {
        self.compiler.context(&output.product)
    }
    pub(crate) fn root(&self) -> &Node {
        &self.compiler.resolution.document.root
    }
    pub(crate) fn resolved_nodes(&self) -> impl Iterator<Item = &Resolved> {
        self.compiler.resolution.nodes.iter()
    }
    /// The triangles lowering generated, against `budgets::Limits::generated_triangles`.
    pub(crate) fn generated_triangles(&self) -> usize {
        self.compiler.generated_triangles
    }
    /// What face painting counted against `crate::budgets::Limits::paint_work`: its work, the
    /// triangles that looked among every authored triangle, and how many authored triangles
    /// there are to look among.
    pub(crate) fn paint_usage(&self) -> (usize, usize, usize) {
        (
            self.compiler.paint_work,
            self.compiler.paint_searches,
            self.compiler.authored.len(),
        )
    }
    pub(crate) fn visual_placements<'b>(
        &'b self,
        kind: &'b str,
    ) -> impl Iterator<Item = &'b crate::resolve::Resolved> {
        let nodes = &self.compiler.resolution.nodes;
        nodes
            .iter()
            .filter(move |node| node.source.kind == kind && visible_placement(node, nodes))
    }
    /// Visible windows with the frame, width and height fitted to their openings.
    pub(crate) fn windows(&self) -> impl Iterator<Item = (&Resolved, Matrix, f64, f64)> {
        let nodes = &self.compiler.resolution.nodes;
        self.compiler
            .window_fits
            .iter()
            .filter(|(index, _)| visible_placement(&nodes[**index], nodes))
            .map(|(index, fit)| (&nodes[*index], fit.matrix, fit.width, fit.height))
    }
    pub(crate) fn collision_placements<'b>(
        &'b self,
        kind: &'b str,
    ) -> impl Iterator<Item = &'b crate::resolve::Resolved> {
        let nodes = &self.compiler.resolution.nodes;
        nodes.iter().filter(move |node| {
            node.source.kind == kind
                && node
                    .source
                    .boolean("collidable", visible_placement(node, nodes))
        })
    }
    pub(crate) fn frame(&self, id: &str) -> Option<superspec_geometry::Matrix> {
        self.compiler.resolution.frames.get(id).copied()
    }
    pub(crate) fn facade_attachment(
        &self,
        node: &Resolved,
    ) -> Result<super::facade::Attachment, Diagnostic> {
        self.compiler.facade_attachment(node)
    }
    pub(crate) fn stair_item(&self, node: &Resolved) -> Option<&super::flights::StairItem> {
        let index = self.compiler.resolution.ids.get(&node.id)?;
        self.compiler.flights.get(index)?.item.as_ref()
    }
    pub(crate) fn asset(&self, path: &str) -> Result<std::sync::Arc<[u8]>, String> {
        self.compiler.asset(path)
    }
    pub(crate) fn check_cancelled(&self) -> Result<(), Diagnostic> {
        if (self.compiler.cancelled)() {
            Err(self.root().fail("CANCELLED", "Compilation cancelled."))
        } else {
            Ok(())
        }
    }
    pub(crate) fn publish_material_assets(
        &self,
        scene: &mut Scene,
        source: Option<&Node>,
    ) -> Result<(), Diagnostic> {
        self.compiler.load_material_assets(scene, source)
    }

    pub(crate) fn publish_assets(
        &self,
        scene: &mut Scene,
        fallback_source: Option<&Node>,
    ) -> Result<(), Diagnostic> {
        self.publish_material_assets(scene, fallback_source)?;
        scene.manifest.openings = self
            .compiler
            .resolution
            .nodes
            .iter()
            .filter(|n| n.source.kind == "opening")
            .map(|n| {
                let mut source = n.source.clone();
                source.id = n.id.clone();
                source
            })
            .collect();
        Ok(())
    }
}

fn visible_placement(node: &crate::resolve::Resolved, nodes: &[crate::resolve::Resolved]) -> bool {
    node.source.boolean("visible", true)
        && std::iter::successors(node.parent, |index| nodes[*index].parent).all(|index| {
            let source = &nodes[index].source;
            source.boolean("visible", true) && source.kind != "collision"
        })
}
