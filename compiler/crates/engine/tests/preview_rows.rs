//! Row transport of the editor preview (`superspec_model::updates::rows`): moving one tree beside a
//! planted plaza sends that tree's rows and nothing of the batches it did not change.
use serde_json::Value;
use std::path::{Path, PathBuf};
use superspec_engine::{Session, studiospec::preview::Preview};

fn project() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../projects/open-park")
}

/// A catalog key from the engine's library roots, or a file of the open-park project.
fn read(name: &str) -> Result<Vec<u8>, String> {
    let catalog = superspec_catalog::image_name(name)
        .map(|file| format!("@standard/images/{file}"))
        .or_else(|| name.starts_with('@').then(|| name.to_owned()));
    let path = match catalog {
        Some(key) => Path::new(env!("CARGO_MANIFEST_DIR")).join("src").join(
            superspec_catalog::asset(&key)
                .ok_or_else(|| format!("Unknown catalog asset {name}."))?
                .source,
        ),
        None => project().join(name),
    };
    std::fs::read(&path).map_err(|error| format!("{name}: {error}"))
}

/// The compact update's header and payload length; a chunked update carries its batches in the
/// compact update of its tail, after the chunks' geometry and resources.
fn header(bytes: &[u8]) -> (Value, usize) {
    let length = u32::from_le_bytes(bytes[4..8].try_into().unwrap()) as usize;
    let header: Value = serde_json::from_slice(&bytes[8..8 + length]).unwrap();
    if bytes[..4] == *b"LSU3" {
        let skip =
            header["geometryBytes"].as_u64().unwrap() + header["resourceBytes"].as_u64().unwrap();
        return self::header(&bytes[8 + length + skip as usize..]);
    }
    (header, bytes.len() - 8 - length)
}

fn scene(tree: &str) -> String {
    format!(
        r##"<architecture version="1" id="rows" name="Rows" units="meters" validation="premap" theme="modern-industrial">
  <material id="ground" role="wall-concrete" color="#8e939a" roughness="0.82"/>
  <profile id="outline" points="-4 -4; 80 -4; 80 40; -4 40"/>
  <slab id="base" profile="outline" elevation="0" thickness="0.25" material="ground"/>
  <floor id="lawn" src="park.prefab.json" points="0 0; 30 0; 30 30; 0 30" elevation="0.05" program="garden" density="standard" seed="1" use="plaza" thickness="0.05"/>
  <foliage id="moved" src="@standard/trees/industrial-courtyard/painterly-young.tree.json" position="{tree}"/>
  <foliage id="still" src="@standard/trees/industrial-courtyard/painterly-young.tree.json" position="60 30 0"/>
</architecture>"##
    )
}

fn preview() -> Preview {
    let mut preview = Preview::default();
    preview.draft_materials = true;
    preview.compact = true;
    preview
}

#[test]
fn a_tree_move_beside_a_planted_plaza_sends_only_that_trees_rows() {
    let session = Session::default();
    let mut editor = preview();
    let (opened, moved) = (scene("50 10 0"), scene("51 10 0"));
    editor
        .update(&session, &opened, 1, None, &read, &|| false)
        .unwrap();
    let update = editor
        .update(&session, &moved, 2, Some(1), &read, &|| false)
        .unwrap();
    // The same revision built alone lists every batch record.
    let full = preview()
        .update(&Session::default(), &moved, 2, None, &read, &|| false)
        .unwrap();
    let (records, _) = header(&full);
    let records = records["batches"]["records"].as_array().unwrap().clone();
    let (update, payload) = header(&update);
    assert_eq!(update["batchMeshes"], serde_json::json!([]));
    let travel = update["batchInstances"].as_array().expect("row transport");
    assert_eq!(travel.len(), records.len());
    let plaza = records
        .iter()
        .filter(|record| record["objectId"].as_str().unwrap().starts_with("lawn"))
        .count();
    assert!(plaza > 0, "the plaza is planted");
    let mut rows = 0;
    let mut floats = 0;
    for (record, entry) in records.iter().zip(travel) {
        let entry = entry.as_array().expect("no batch travels whole");
        let object = record["objectId"].as_str().unwrap();
        if object != "moved" {
            assert_eq!(entry.len(), 1, "{} is unchanged", record["id"]);
            continue;
        }
        // The moved tree's batches each send their one row, replacing the base's.
        let changed = entry[2].as_array().unwrap();
        assert_eq!(changed.len(), 1);
        assert!(changed[0][1].is_u64(), "the row replaces its base row");
        rows += 1;
        let instance = record["attributes"].as_array().map_or(0, |attributes| {
            attributes
                .iter()
                .filter(|attribute| attribute["domain"] == "instance")
                .map(|attribute| attribute["components"].as_u64().unwrap() as usize)
                .sum()
        });
        floats +=
            10 + if record.get("valueStart").is_some() {
                4
            } else {
                0
            } + if record.get("tintStart").is_some() {
                3
            } else {
                0
            } + instance;
    }
    assert!(rows > 0, "the moved tree has batches");
    // The payload is those rows: no mesh, image or other batch's instances.
    assert_eq!(payload, 4 * floats);
}
