//! Persistent offline planar map requests over the publisher's binary framing.
use super::{archive, delivery_frames, files::cancelled, input::Input};
use serde::Deserialize;
use serde_json::json;
use std::{collections::VecDeque, sync::Mutex, thread};
use superspec_engine::{
    Session,
    authoring::{Diagnostic, PlanarMaterialChart, PlanarMaterialMaps, PreparedPlanarMaterials},
};
use superspec_types::limits::MAX_PROJECT_FILE_BYTES;

const NAME: &str = "Planar materials";
const MAX_CHART_BYTES: usize = 4 * 1024 * 1024;
const MAX_JOBS: usize = 12;
const MAX_MAP_BYTES: usize = 96 * 1024 * 1024;
const MAX_WORKERS: usize = 4;

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
enum Request {
    Open { bytes: usize, workers: usize },
    Bake { bytes: usize },
}

fn diagnostics(errors: Vec<Diagnostic>) -> String {
    json!({ "diagnostics": errors }).to_string()
}

fn bake(
    prepared: &PreparedPlanarMaterials,
    workers: usize,
    charts: Vec<PlanarMaterialChart>,
) -> Result<(Vec<u8>, Vec<u8>), String> {
    if !(1..=MAX_JOBS).contains(&charts.len()) {
        return Err(format!("A planar wave requires 1 to {MAX_JOBS} charts."));
    }
    let sizes: Vec<_> = charts
        .iter()
        .map(|chart| [chart.domain.width, chart.domain.height])
        .collect();
    let bytes = sizes.iter().try_fold(0usize, |sum, &[w, h]| {
        sum.checked_add(w.checked_mul(h)?.checked_mul(12)?)
    });
    let Some(bytes) = bytes.filter(|&n| n <= MAX_MAP_BYTES) else {
        return Err(format!(
            "Planar wave output exceeds its {MAX_MAP_BYTES} byte allowance."
        ));
    };
    let workers = workers.min(charts.len());
    let append_maps = |payload: &mut Vec<u8>, baked: PlanarMaterialMaps| {
        payload.extend(baked.base_color);
        payload.extend(baked.normal);
        payload.extend(baked.properties);
    };
    let mut payload = Vec::with_capacity(bytes);
    if workers == 1 {
        for chart in charts {
            append_maps(
                &mut payload,
                prepared.bake(chart, &cancelled).map_err(diagnostics)?,
            );
        }
    } else {
        let queue = Mutex::new(charts.into_iter().enumerate().collect::<VecDeque<_>>());
        let mut results = thread::scope(|scope| {
            let handles = (0..workers)
                .map(|_| {
                    scope.spawn(|| {
                        let mut results = Vec::new();
                        loop {
                            let next = queue.lock().expect("planar job queue is live").pop_front();
                            let Some((index, chart)) = next else { break };
                            results.push((index, prepared.bake(chart, &cancelled)));
                        }
                        results
                    })
                })
                .collect::<Vec<_>>();
            let mut results = Vec::new();
            for worker in handles {
                results.extend(worker.join().map_err(|_| "Planar chart worker failed.")?);
            }
            Ok::<_, String>(results)
        })?;
        // The workers finish independently. Each response retains the submitted chart order.
        results.sort_unstable_by_key(|(index, _)| *index);
        for (_, result) in results {
            append_maps(&mut payload, result.map_err(diagnostics)?);
        }
    }
    let header = delivery_frames::reply(NAME, &json!({ "bytes": payload.len(), "sizes": sizes }))?;
    Ok((header, payload))
}

pub(super) fn run() -> Result<(), String> {
    let mut prepared = None;
    delivery_frames::run(NAME, |input, header| {
        let request = serde_json::from_slice(header).map_err(|error| error.to_string())?;
        let (bytes, limit) = match request {
            Request::Open { bytes, .. } if prepared.is_none() => (bytes, MAX_PROJECT_FILE_BYTES),
            Request::Open { .. } => return Err("A planar lane already has a project.".into()),
            Request::Bake { bytes } if prepared.is_some() => (bytes, MAX_CHART_BYTES),
            Request::Bake { .. } => {
                return Err("Open a project before requesting its charts.".into());
            }
        };
        if !(1..=limit).contains(&bytes) {
            return Err(format!(
                "Planar material request exceeds its {limit} byte allowance."
            ));
        }
        let mut body = vec![0; bytes];
        std::io::Read::read_exact(input, &mut body).map_err(|error| error.to_string())?;
        match request {
            Request::Open { workers, .. } => {
                if !(1..=MAX_WORKERS).contains(&workers) {
                    return Err(format!(
                        "Planar materials require 1 to {MAX_WORKERS} workers."
                    ));
                }
                let workers = thread::available_parallelism()
                    .map_or(1, |n| n.get())
                    .min(workers);
                let bundle = Input::with_companions(archive::read(&body)?)?;
                drop(body);
                let mut session = Session::default();
                prepared = Some((
                    session
                        .prepare_planar_materials(
                            &bundle.project,
                            &|name| bundle.asset(name),
                            &cancelled,
                        )
                        .map_err(diagnostics)?,
                    workers,
                ));
                Ok((
                    delivery_frames::reply(
                        NAME,
                        &json!({
                            "bytes": 0, "jobCount": MAX_JOBS, "mapBytes": MAX_MAP_BYTES,
                        }),
                    )?,
                    Vec::new(),
                ))
            }
            Request::Bake { .. } => {
                let charts = serde_json::from_slice(&body).map_err(|error| error.to_string())?;
                let (library, workers) = prepared.as_ref().expect("opened above");
                bake(library, *workers, charts)
            }
        }
    })
}
