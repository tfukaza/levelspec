//! Writes the TypeScript module of wire constants and declarations to the given path.
use superspec_engine::treespec::looks::canopy::{branch_cards, cards, stroke_normals};

fn main() -> std::process::ExitCode {
    let mut paths = std::env::args_os().skip(1).map(std::path::PathBuf::from);
    let Some(path) = paths.next() else {
        eprintln!(
            "Usage: superspec-contracts <out.ts> [lighting-shaders.ts] [material-looks.ts] [material-program.ts] [graphics.ts] [graphics.json] [virtual-sky.ts] [scene-records.ts]"
        );
        return std::process::ExitCode::FAILURE;
    };
    let mut typescript = superspec_model::contracts::typescript();
    let material_program = superspec_engine::materialspec::program::shader_typescript();
    typescript.push_str(&material_program);
    typescript.push_str(&superspec_engine::treespec::looks::gaussian::typescript());
    let branch_atlas = serde_json::json!({
        "cellSize": branch_cards::CELL_SIZE,
        "grid": branch_cards::GRID,
        "lengths": branch_cards::FAMILY_LENGTHS,
        "rowFamilies": branch_cards::ROW_FAMILIES,
    });
    typescript.push_str(&format!(
        "\nexport const BRANCH_CARD_ATLAS = {branch_atlas} as const;\n"
    ));
    let leaf_atlas = serde_json::json!({
        "cellSize": cards::ATLAS_CELL,
        "grid": cards::ATLAS_GRID,
        "seed": cards::ATLAS_SEED,
        "melt": cards::ATLAS_MELT,
        "maxMelt": cards::MAX_MELT,
    });
    typescript.push_str(&format!(
        "export const LEAF_CARD_ATLAS = {leaf_atlas} as const;\n"
    ));
    let stroke_normals = serde_json::json!({
        "size": stroke_normals::TILE_SIZE,
        "paintedMassBrush": stroke_normals::PAINTED_MASS_BRUSH,
    });
    typescript.push_str(&format!(
        "export const LEAF_STROKE_NORMALS = {stroke_normals} as const;\n"
    ));
    let data_recipe = serde_json::json!(superspec_codec::ktx2::DATA_RECIPE);
    typescript.push_str(&format!(
        "\nexport const KTX2_DATA_RECIPE = {data_recipe} as const;\n"
    ));
    let foliage = match superspec_catalog::foliage() {
        Ok(foliage) => foliage,
        Err(error) => {
            eprintln!("Cannot index shipped foliage: {error}");
            return std::process::ExitCode::FAILURE;
        }
    };
    let foliage_starters: Vec<_> = foliage
        .into_iter()
        .filter_map(|asset| {
            let meta = asset.header.meta.filter(|meta| meta.starter)?;
            Some(serde_json::json!({
                "key": asset.key,
                "kind": asset.header.kind,
                "label": meta.label?,
                "source": superspec_catalog::text(asset.key)?,
            }))
        })
        .collect();
    let foliage_starters = serde_json::json!(foliage_starters);
    typescript.push_str(&format!(
        "\nexport const FOLIAGE_STARTERS: readonly {{ key: string; kind: \"tree\" | \"grass\"; label: string; source: string }}[] = {foliage_starters};\n"
    ));
    let materials = match superspec_catalog::material_metadata() {
        Ok(materials) => materials,
        Err(error) => {
            eprintln!("Cannot index shipped materials: {error}");
            return std::process::ExitCode::FAILURE;
        }
    };
    let material_starters: Vec<_> = materials
        .iter()
        .filter(|(_, meta)| meta.starter)
        .map(|(id, meta)| serde_json::json!({ "id": id, "label": meta.label.as_deref().unwrap_or(id) }))
        .collect();
    let material_starters = serde_json::json!(material_starters);
    typescript.push_str(&format!(
        "export const MATERIAL_STARTERS: readonly {{ id: string; label: string }}[] = {material_starters};\n"
    ));
    if let Err(error) = write(&path, typescript) {
        eprintln!("Cannot write {}: {error}", path.display());
        return std::process::ExitCode::FAILURE;
    }
    if let Some(path) = paths.next() {
        let source = superspec_lightingspec::shader_typescript();
        if let Err(error) = write(&path, source) {
            eprintln!("Cannot write {}: {error}", path.display());
            return std::process::ExitCode::FAILURE;
        }
    }
    if let Some(path) = paths.next() {
        let source = superspec_engine::materialspec::look_shader::typescript();
        if let Err(error) = write(&path, source) {
            eprintln!("Cannot write {}: {error}", path.display());
            return std::process::ExitCode::FAILURE;
        }
    }
    if let Some(path) = paths.next() {
        let declaration = material_program
            .trim_start()
            .lines()
            .map(str::trim_end)
            .collect::<Vec<_>>()
            .join("\n")
            + "\n";
        if let Err(error) = write(&path, declaration) {
            eprintln!("Cannot write {}: {error}", path.display());
            return std::process::ExitCode::FAILURE;
        }
    }
    let emit: [fn() -> String; 4] = [
        superspec_graphics::typescript,
        || superspec_graphics::profiles_json().to_owned(),
        superspec_engine::materialspec::authoring::virtual_sky::typescript,
        scene_records,
    ];
    for (path, emit) in paths.zip(emit) {
        if let Err(error) = write(&path, emit()) {
            eprintln!("Cannot write {}: {error}", path.display());
            return std::process::ExitCode::FAILURE;
        }
    }
    std::process::ExitCode::SUCCESS
}

fn scene_records() -> String {
    use superspec_types::{bake, baked_resources, color, lighting, lod, style};

    let mut source = superspec_types::scene_records::typescript();
    source.push_str(&format!(
        "\nexport const BAKED_LIGHTING_RESOURCES_VERSION = {} as const;\n",
        baked_resources::VERSION
    ));
    source.push_str(&format!(
        "export const COMPACT_TRANSPORT_BYTES = {} as const;\nexport const REC709_LUMINANCE = {} as const;\n",
        baked_resources::COMPACT_TRANSPORT_BYTES,
        serde_json::json!(color::REC709_LUMINANCE)
    ));
    source.push_str(&format!(
        "export const GEOMETRY_DETAIL_VERSION = {} as const;\nexport const GEOMETRY_DETAIL_PROFILES = {} as const;\n",
        lod::GEOMETRY_DETAIL_VERSION,
        serde_json::json!(lod::GeometryDetailProfile::ALL)
    ));
    for (name, ty, defaults) in [
        (
            "LIGHTING_DEFAULT",
            "LightingRecord",
            serde_json::json!(lighting::Lighting::default()),
        ),
        (
            "LIGHTING_SKY_DEFAULT",
            "LightingSky",
            serde_json::json!(lighting::Sky::default()),
        ),
        (
            "LIGHTING_BAKE_DEFAULT",
            "LightingBake",
            serde_json::json!(lighting::Bake::default()),
        ),
        (
            "LIGHTING_INDIRECT_DEFAULT",
            "LightingIndirect",
            serde_json::json!(lighting::IndirectLighting::default()),
        ),
        (
            "STYLE_DEFAULT",
            "StyleRecord",
            serde_json::json!(style::Style::photoreal()),
        ),
        (
            "STYLE_OCCLUSION_DEFAULT",
            "StyleOcclusion",
            serde_json::json!(style::Occlusion::default()),
        ),
        (
            "STYLE_BOUNCE_FILTER_DEFAULT",
            "StyleBounceFilter",
            serde_json::json!(style::BounceFilter::default()),
        ),
    ] {
        source.push_str(&format!("export const {name}: {ty} = {defaults};\n"));
    }
    let limits = serde_json::json!({
        "angleRadius": lighting::SUN_ANGULAR_RADIUS,
        "maxLights": lighting::MAX_LIGHTS,
        "maxVolumes": lighting::MAX_VOLUMES,
        "maxCoordinate": lighting::MAX_COORDINATE,
        "minProbeSamples": lighting::MIN_PROBE_SAMPLES,
        "maxProbeSamples": lighting::MAX_PROBE_SAMPLES,
        "reflectionResolution": lighting::DEFAULT_REFLECTION_RESOLUTION,
        "minLightmapPageEdge": bake::MIN_LIGHTMAP_PAGE_EDGE,
        "maxLightmapPageEdge": bake::MAX_LIGHTMAP_PAGE_EDGE,
        "minProbeSpacing": bake::MIN_PROBE_SPACING,
        "maxProbeSpacing": bake::MAX_PROBE_SPACING,
    });
    source.push_str(&format!(
        "export const LIGHTING_LIMITS = {limits} as const;\n"
    ));
    let grass_blur_limits = serde_json::json!({
        "maxPatchBytes": superspec_types::batch::MAX_FOLIAGE_PATCH_BYTES,
        "maxRadiusPixels": style::MAX_GRASS_BLUR_RADIUS_PIXELS,
    });
    source.push_str(&format!(
        "export const STYLE_GRASS_BLUR_LIMITS = {grass_blur_limits} as const;\n"
    ));
    source
}

fn write(path: &std::path::Path, typescript: String) -> std::io::Result<()> {
    path.parent().map_or(Ok(()), std::fs::create_dir_all)?;
    std::fs::write(path, typescript)
}
