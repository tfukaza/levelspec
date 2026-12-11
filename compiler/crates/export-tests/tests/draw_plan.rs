//! Authored batch statements reach the delivered document through one plan.
use serde_json::Value;
use superspec_engine::compile;
use superspec_export::{Options, Purpose, glb};

const SOURCE: &str = r##"<architecture version="1" id="yard">
<material id="steel" color="#808890"/>
<material id="glass" color="#ffffff" opacity="0.5"/>
<box id="post-a" position="0 0 0" width="0.2" depth="0.2" height="2" material="steel"/>
<box id="post-b" position="1 0 0" width="0.2" depth="0.2" height="2" material="steel"/>
<box id="lever" position="2 0 0" width="0.2" depth="0.2" height="1" collidable="false" material="steel" batch="separate"/>
<group id="signs" batch-group="signage">
  <box id="sign-a" position="3 0 0" width="0.2" depth="0.2" height="1" collidable="false" material="steel"/>
  <box id="sign-b" position="4 0 0" width="0.2" depth="0.2" height="1" collidable="false" material="steel"/>
</group>
<box id="pane" position="5 0 0" width="1" depth="0.05" height="2" collidable="false" material="glass"/>
</architecture>"##;

fn document(purpose: Purpose) -> Value {
    let scene = compile(SOURCE, 1).unwrap();
    let bytes = glb(
        &scene,
        &Options {
            purpose,
            ..Default::default()
        },
    )
    .unwrap();
    let length = u32::from_le_bytes(bytes[12..16].try_into().unwrap()) as usize;
    serde_json::from_slice(&bytes[20..20 + length]).unwrap()
}

fn group<'a>(plan: &'a Value, member: &str) -> &'a Value {
    plan["groups"]
        .as_array()
        .unwrap()
        .iter()
        .find(|group| {
            group["members"]
                .as_array()
                .unwrap()
                .iter()
                .any(|id| id.as_str().is_some_and(|id| id.starts_with(member)))
        })
        .unwrap_or_else(|| panic!("{member} is planned"))
}

#[test]
fn authored_batch_statements_shape_the_delivered_draw_plan() {
    let doc = document(Purpose::Visual);
    let plan = &doc["extras"]["superspecDrawPlan"];
    assert_eq!(plan["version"], 1);
    let posts = group(plan, "post-a");
    assert_eq!(posts["strategy"], "merged");
    assert_eq!(posts["id"], group(plan, "post-b")["id"]);
    let lever = group(plan, "lever");
    assert_eq!(lever["strategy"], "single");
    assert_eq!(lever["blocker"], "authored");
    let signs = group(plan, "sign-a");
    assert_eq!(signs["authoredGroup"], "signage");
    assert_eq!(signs["id"], group(plan, "sign-b")["id"]);
    assert_ne!(signs["id"], posts["id"]);
    assert_eq!(group(plan, "pane")["blocker"], "blend");
    let summary = &plan["summary"];
    assert!(summary["plannedDraws"].as_u64() < summary["sourceDraws"].as_u64());
    // Every delivered visual node belongs to exactly one planned submission.
    let members: Vec<&str> = plan["groups"]
        .as_array()
        .unwrap()
        .iter()
        .flat_map(|group| group["members"].as_array().unwrap())
        .filter_map(Value::as_str)
        .collect();
    for node in doc["nodes"].as_array().unwrap() {
        if let Some(id) = node["extras"]["meshId"].as_str() {
            assert_eq!(
                members.iter().filter(|member| **member == id).count(),
                1,
                "{id}"
            );
        }
    }
}

#[test]
fn collision_delivery_carries_no_draw_plan() {
    assert!(document(Purpose::Collision)["extras"]["superspecDrawPlan"].is_null());
}

#[test]
fn an_unknown_batch_statement_fails_at_its_source() {
    let invalid = SOURCE.replace("batch=\"separate\"", "batch=\"sometimes\"");
    let error = compile(&invalid, 1).unwrap_err();
    assert!(error.to_string().contains("batch must be"), "{error}");
}
