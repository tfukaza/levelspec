//! A prepared receiver project for a bounded sequence of offline field reads.
use super::{
    archive, delivery, delivery_frames,
    files::cancelled,
    input::Input,
    shading::{compute_bake, fields},
};
use serde::Deserialize;
use serde_json::json;
use std::io::Read;
use superspec_engine::{
    Session,
    authoring::{
        Diagnostic, MAX_PROPERTY_SAMPLE_CHECK, MaterialSampleCheck, PreparedProject,
        occlusion_store::OcclusionStore,
    },
};
use superspec_types::limits::{MAX_BAKED_FIELD_BYTES, MAX_BAKED_FIELDS, MAX_PROJECT_FILE_BYTES};
use superspec_types::material::shader::{MaterialBakeOutput, MaterialBakeRows};

const NAME: &str = "Project fields";

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase")]
enum Request {
    Open {
        bytes: usize,
        #[serde(default, rename = "withOcclusion")]
        with_occlusion: bool,
    },
    Read {
        mesh: String,
        names: Vec<String>,
    },
    Normal {
        mesh: String,
    },
    Compute {
        mesh: String,
        output: MaterialBakeOutput,
        rows: Option<MaterialBakeRows>,
    },
    Samples {
        mesh: String,
        output: MaterialBakeOutput,
        #[serde(rename = "sampleKey")]
        sample_key: String,
        count: usize,
    },
}

fn input_asset(
    bundle: &Input,
    occlusion: &OcclusionStore,
    name: &str,
) -> Result<std::sync::Arc<[u8]>, String> {
    occlusion
        .get(name)
        .cloned()
        .map(Ok)
        .unwrap_or_else(|| bundle.asset(name))
}

fn diagnostics(errors: Vec<Diagnostic>) -> String {
    json!({ "diagnostics": errors }).to_string()
}

fn reply(payload: Vec<u8>, failed: bool) -> Result<(Vec<u8>, Vec<u8>), String> {
    let mut metadata = json!({ "bytes": payload.len() });
    if failed {
        metadata["error"] = json!(true);
    }
    Ok((delivery_frames::reply(NAME, &metadata)?, payload))
}

pub(super) fn run() -> Result<(), String> {
    let mut session = Session::default();
    let mut occlusion = OcclusionStore::default();
    let mut opened: Option<(Input, PreparedProject)> = None;
    delivery_frames::run(NAME, |input, header| {
        let request =
            serde_json::from_slice::<Request>(header).map_err(|error| error.to_string())?;
        match request {
            Request::Open {
                bytes,
                with_occlusion,
            } => {
                if opened.is_some() {
                    return Err("A prepared field lane already has a project.".into());
                }
                if !(1..=MAX_PROJECT_FILE_BYTES).contains(&bytes) {
                    return Err("Project archive exceeds its allowance.".into());
                }
                let mut archive_bytes = vec![0; bytes];
                input
                    .read_exact(&mut archive_bytes)
                    .map_err(|error| error.to_string())?;
                let bundle = Input::with_companions(archive::read(&archive_bytes)?)?;
                drop(archive_bytes);
                let (project, _) = if with_occlusion {
                    delivery::prepare_planes(
                        &mut session,
                        &mut occlusion,
                        &bundle,
                        None,
                        1,
                        &cancelled,
                    )
                    .map_err(diagnostics)?
                } else {
                    (std::borrow::Cow::Borrowed(&bundle.project), None)
                };
                let prepared = session
                    .prepare_project_fields(
                        &project,
                        1,
                        &|name| input_asset(&bundle, &occlusion, name),
                        &cancelled,
                    )
                    .map_err(diagnostics)?;
                drop(project);
                opened = Some((bundle, prepared));
                Ok((
                    delivery_frames::reply(
                        NAME,
                        &json!({
                            "bytes": 0, "fieldBytes": MAX_BAKED_FIELD_BYTES, "fieldCount": MAX_BAKED_FIELDS
                        }),
                    )?,
                    Vec::new(),
                ))
            }
            Request::Read { mesh, names } => {
                let (bundle, prepared) = opened
                    .as_ref()
                    .ok_or("Open a project before reading its fields.")?;
                let result = session.bake_prepared_fields(
                    prepared,
                    &mesh,
                    &names,
                    1,
                    &|name| input_asset(bundle, &occlusion, name),
                    &cancelled,
                );
                let mut buffer = Vec::new();
                let metadata = match result {
                    Ok(bake) => json!({ "fields": fields(&mut buffer, bake) }),
                    Err(errors) => return reply(diagnostics(errors).into_bytes(), true),
                };
                let payload = delivery::editor_packet(&metadata, buffer)?;
                reply(payload, false)
            }
            Request::Normal { mesh } => {
                let (bundle, prepared) = opened
                    .as_ref()
                    .ok_or("Open a project before reading its normal maps.")?;
                match session.bake_prepared_normal(
                    prepared,
                    &mesh,
                    1,
                    &|name| input_asset(bundle, &occlusion, name),
                    &cancelled,
                ) {
                    Ok(image) => reply(image.bytes.to_vec(), false),
                    Err(errors) => reply(diagnostics(errors).into_bytes(), true),
                }
            }
            Request::Compute { mesh, output, rows } => {
                let (bundle, prepared) = opened
                    .as_ref()
                    .ok_or("Open a project before staging its compute maps.")?;
                let assets = |name: &str| input_asset(bundle, &occlusion, name);
                let result = match rows {
                    Some(rows) => session.prepare_project_compute_bake_rows(
                        prepared, &mesh, output, rows, 1, &assets, &cancelled,
                    ),
                    None => session.prepare_project_compute_bake(
                        prepared, &mesh, output, 1, &assets, &cancelled,
                    ),
                };
                let mut buffer = Vec::new();
                match result {
                    Ok(bake) => {
                        let metadata = json!({ "computeBake": compute_bake(&mut buffer, bake) });
                        reply(delivery::editor_packet(&metadata, buffer)?, false)
                    }
                    Err(errors) => reply(diagnostics(errors).into_bytes(), true),
                }
            }
            Request::Samples {
                mesh,
                output,
                sample_key,
                count,
            } => {
                let (bundle, prepared) = opened
                    .as_ref()
                    .ok_or("Open a project before reading its material samples.")?;
                if count > MAX_PROPERTY_SAMPLE_CHECK {
                    return Err(format!(
                        "Material sample count exceeds {MAX_PROPERTY_SAMPLE_CHECK}."
                    ));
                }
                let mut bytes = vec![0; count * 4];
                input
                    .read_exact(&mut bytes)
                    .map_err(|error| error.to_string())?;
                let texels = bytes
                    .chunks_exact(4)
                    .map(|bytes| u32::from_le_bytes(bytes.try_into().unwrap()))
                    .collect::<Vec<_>>();
                let check = MaterialSampleCheck {
                    output,
                    sample_key: &sample_key,
                    texels: &texels,
                };
                match session.read_project_sample_bytes(
                    prepared,
                    &mesh,
                    check,
                    1,
                    &|name| input_asset(bundle, &occlusion, name),
                    &cancelled,
                ) {
                    Ok(samples) => reply(samples, false),
                    Err(errors) => reply(diagnostics(errors).into_bytes(), true),
                }
            }
        }
    })
}
