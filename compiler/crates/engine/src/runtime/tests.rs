#[test]
fn graph_and_external_producers_share_retention_without_crossing_partition_budgets() {
    use super::{
        dependencies::{Node, Plan, Runtime, producer_key},
        store::Retention,
    };
    let runtime = Runtime::new(16);
    let raster = Retention {
        name: "raster-fixture",
        bytes: 9,
        entries: 2,
    };
    let binding = Retention {
        name: "binding-fixture",
        bytes: 20,
        entries: 1,
    };
    let key = producer_key("fixture-v1", b"one");
    let plan = Plan::new(
        vec![Node {
            id: "one".into(),
            implementation: "fixture-v1".into(),
            inputs: b"one".to_vec(),
            dependencies: vec![],
            source: None,
        }],
        vec!["one".into()],
    )
    .unwrap();
    assert_eq!(plan.key("one"), Some(key));
    runtime.retain(raster, key, "raster", 9, false).unwrap();
    runtime
        .retain(raster, key, "ignored duplicate", 9, false)
        .unwrap();
    assert_eq!(*runtime.lookup(raster, &key).unwrap().unwrap(), "raster");
    let graph = runtime
        .run(1, &plan, &|| false, |_, _, _| Ok(("graph", 16)))
        .unwrap();
    assert_eq!(*graph["one"], "graph");
    assert_eq!(runtime.retained(raster).unwrap(), (1, 9));
    runtime
        .retain(binding, key, "first binding", 12, true)
        .unwrap();
    let retained = runtime.lookup(binding, &key).unwrap().unwrap();
    runtime
        .retain(binding, key, "replacement", 16, true)
        .unwrap();
    assert_eq!(*retained, "first binding");
    assert_eq!(
        *runtime.lookup(binding, &key).unwrap().unwrap(),
        "replacement"
    );
    runtime.retain(binding, key, "oversized", 21, true).unwrap();
    assert_eq!(
        *runtime.lookup(binding, &key).unwrap().unwrap(),
        "replacement"
    );
    let other = producer_key("fixture-v1", b"two");
    runtime
        .retain(raster, other, "second raster", 9, false)
        .unwrap();
    assert!(runtime.lookup(raster, &key).unwrap().is_none());
    assert_eq!(runtime.retained(binding).unwrap(), (1, 16));
    let warm = runtime
        .run(2, &plan, &|| false, |_, _, _| {
            panic!("other partitions must not evict graph artifacts")
        })
        .unwrap();
    assert!(std::sync::Arc::ptr_eq(&graph["one"], &warm["one"]));
    runtime.clear().unwrap();
    assert_eq!(runtime.retained(raster).unwrap(), (0, 0));
    assert_eq!(runtime.retained(binding).unwrap(), (0, 0));
    let rebuilt = runtime
        .run(3, &plan, &|| false, |_, _, _| Ok(("rebuilt", 7)))
        .unwrap();
    assert_eq!(*rebuilt["one"], "rebuilt");
}
