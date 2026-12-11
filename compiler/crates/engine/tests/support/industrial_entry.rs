use superspec_geometry::Matrix;
use superspec_types::architecture::{V3, Value};

/// World positions of the actual door jambs, independent of the planner's chosen edge.
pub fn door(scene: &superspec_model::Scene) -> Option<[V3; 2]> {
    let mut entries = scene.manifest.architecture.as_ref().unwrap().objects.iter().filter(|o| {
        o.assemblies.iter().any(|id| id == "office")
            && matches!(o.attributes.get("src"), Some(Value::Text(src)) if src.ends_with("/glazed-entry-frame.geometry.json"))
            && !o.id.contains("/terrace/")
    });
    let frame = entries.next()?;
    assert!(entries.next().is_none(), "duplicate ground doors");
    let Value::Text(parameters) = &frame.attributes["parameters"] else {
        panic!("missing door sizing");
    };
    let parameters: serde_json::Value = serde_json::from_str(parameters).unwrap();
    let width = parameters["width"].as_f64().unwrap();
    Some([frame.matrix[3], Matrix(frame.matrix).point([width, 0., 0.])])
}

/// Y-up partitions in one GLB primitive. A single mesh bound would close the passage.
pub fn partition_glb() -> Vec<u8> {
    let mut positions = Vec::new();
    for (a, b) in [(0_f32, 6_f32), (8., 10.)] {
        for (y, z) in [(0., a), (3., a), (3., b), (0., a), (3., b), (0., b)] {
            positions.extend([0., y, z]);
        }
    }
    let bytes: Vec<_> = positions.into_iter().flat_map(f32::to_le_bytes).collect();
    let doc = serde_json::json!({
        "asset": {"version": "2.0"}, "scene": 0, "scenes": [{"nodes": [0]}],
        "nodes": [{"mesh": 0, "translation": [2, 0, 0]}],
        "meshes": [{"primitives": [{"attributes": {"POSITION": 0}}]}],
        "accessors": [{"bufferView": 0, "componentType": 5126, "count": 12, "type": "VEC3",
                        "min": [0, 0, 0], "max": [0, 3, 10]}],
        "buffers": [{"byteLength": bytes.len()}],
        "bufferViews": [{"buffer": 0, "byteLength": bytes.len()}]
    });
    superspec_codec::glb::write(serde_json::to_vec(&doc).unwrap(), bytes).unwrap()
}
