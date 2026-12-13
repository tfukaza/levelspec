//! Kept scene pieces entering a build: the copy-out path when a local mesh is already held as
//! another allocation, and failures that match a fresh build's.
use super::ItemOutput;
use crate::authoring::item_memo::Placed;
use std::{
    collections::BTreeSet,
    sync::{Arc, Mutex},
};
use superspec_model::{
    Scene,
    instances::{IDENTITY, Instance, LocalMesh, Model},
};
use superspec_types::diagnostic::SourceLocation;

fn at(line: usize) -> SourceLocation {
    SourceLocation {
        line,
        column: 1,
        offset: line * 10,
        end: Some(line * 10 + 5),
    }
}

fn triangle(x: f64) -> LocalMesh {
    LocalMesh {
        vertex_attributes: Default::default(),
        positions: vec![[x, 0., 0.], [x + 1., 0., 0.], [x, 1., 0.]],
        normals: vec![[0., 0., 1.]; 3],
        uvs: vec![[0., 0.], [1., 0.], [0., 1.]],
        colors: vec![[1.; 3]; 3],
        indices: vec![0, 1, 2],
        tangents: vec![],
    }
}

fn instance(id: &str, host: &str, mesh: &str, line: usize) -> Instance {
    Instance {
        id: id.into(),
        object_id: host.into(),
        mesh: mesh.into(),
        material: None,
        transform: IDENTITY,
        source: at(line),
        visible: true,
        collidable: false,
        baked_lighting: None,
        dedicated_lightmap: None,
    }
}

/// A world with hosts `a` and `b`, each with a mesh of its own.
fn world() -> Scene {
    let mut instances = vec![instance("a", "a", "body", 1), instance("b", "b", "body", 2)];
    for instance in &mut instances {
        instance.collidable = true;
    }
    Model {
        id: "world".into(),
        name: "world".into(),
        meshes: [("body".to_owned(), Arc::new(triangle(9.)))].into(),
        instances,
        ..Default::default()
    }
    .scene(1)
    .unwrap()
}

/// A render-only piece of `host` drawing `mesh` as the local artifact `shared`.
fn piece(host: &str, mesh: Arc<LocalMesh>) -> Model {
    Model {
        id: host.into(),
        name: host.into(),
        meshes: [("leaf".to_owned(), mesh)].into(),
        mesh_artifacts: [("leaf".to_owned(), "shared".to_owned())].into(),
        instances: vec![instance(&format!("{host}/leaf"), host, "leaf", 3)],
        ..Default::default()
    }
}

/// Items drawing locally for every host, as a compact Draft build does.
fn output() -> ItemOutput {
    ItemOutput::new(world())
        .unwrap()
        .retain_local_draws(BTreeSet::new())
}

fn keep(host: &str, mesh: Arc<LocalMesh>) -> Placed {
    let kept = Mutex::new(None);
    output()
        .attach_keeping(host, piece(host, mesh), |scene, receiver| {
            *kept.lock().unwrap() = Some(Placed {
                scene,
                receiver,
                source: at(3),
            });
        })
        .unwrap();
    kept.into_inner().unwrap().unwrap()
}

#[test]
fn a_kept_piece_takes_the_local_mesh_this_build_holds() {
    let kept = keep("a", Arc::new(triangle(0.)));
    // This build holds an equal mesh under the same artifact as another allocation first.
    let held = Arc::new(triangle(0.));
    let built = output()
        .attach_visual("b", piece("b", held.clone()))
        .unwrap()
        .append_kept("a", &at(3), &kept)
        .unwrap()
        .finish();
    for placement in built.local_placements.values() {
        assert!(Arc::ptr_eq(&placement.mesh, &held), "one copy of the mesh");
    }
    let fresh = output()
        .attach_visual("b", piece("b", held.clone()))
        .unwrap()
        .attach_visual("a", piece("a", Arc::new(triangle(0.))))
        .unwrap()
        .finish();
    assert!(built.packet() == fresh.packet());
    assert_eq!(
        format!("{:?}", built.local_placements),
        format!("{:?}", fresh.local_placements)
    );
    // A moved source is followed on the copy-out path as on the shared one.
    let moved = output()
        .attach_visual("b", piece("b", held))
        .unwrap()
        .append_kept("a", &at(7), &kept)
        .unwrap()
        .finish();
    assert!(
        moved
            .manifest
            .meshes
            .iter()
            .any(|mesh| mesh.source == at(7))
    );
}

#[test]
fn a_kept_piece_refuses_other_mesh_data_under_its_artifact() {
    // Artifact identities follow mesh content, so only a damaged piece names this build's
    // artifact with other data: here, a's piece drawing another triangle under its artifact.
    let mut kept = keep("a", Arc::new(triangle(0.)));
    let mut scene = (*kept.scene).clone();
    for placement in scene.local_placements.values_mut() {
        placement.mesh = Arc::new(triangle(5.));
    }
    kept.scene = Arc::new(scene);
    let error = output()
        .attach_visual("b", piece("b", Arc::new(triangle(0.))))
        .unwrap()
        .append_kept("a", &at(3), &kept)
        .err()
        .unwrap();
    assert!(error.contains("inconsistent mesh data"), "{error}");
}

/// A kept piece equals the piece a fresh build makes, and both enter the scene through the same
/// checks, so a hit that cannot be appended fails as the fresh build fails. The piece is kept:
/// building it again would make the same piece and meet the same refusal.
#[test]
fn a_kept_piece_that_cannot_be_appended_fails_as_a_fresh_one() {
    let kept = keep("a", Arc::new(triangle(0.)));
    let shared = output()
        .append_kept("a", &at(3), &kept)
        .unwrap()
        .append_kept("a", &at(3), &kept)
        .err()
        .unwrap();
    let fresh = output()
        .attach_visual("a", piece("a", Arc::new(triangle(0.))))
        .unwrap()
        .attach_visual("a", piece("a", Arc::new(triangle(0.))))
        .err()
        .unwrap();
    assert_eq!(shared, fresh);
    let unknown = output().append_kept("c", &at(3), &kept).err().unwrap();
    assert!(
        unknown.contains("Unknown visual attachment host"),
        "{unknown}"
    );
}
