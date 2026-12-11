//! Reusable, building-local render alternatives using the ordinary AML assembly chain.
use super::procedural::{generated, text};
use std::collections::BTreeSet;
use superspec_aml::architecture::{Document, Node, Value};

pub(super) fn member_lod(
    source: &Node,
    host: &str,
    id: String,
    members: &[String],
    distance: f64,
    member_level: u8,
) -> Node {
    let mut group = generated(
        source,
        "assembly-lod",
        id,
        [("host", text(host)), ("covers", text(&members.join(" ")))],
    );
    group.children.push(generated(
        source,
        "lod",
        String::new(),
        [
            ("distance", Value::Number(distance)),
            ("member-level", Value::Number(member_level.into())),
        ],
    ));
    group
}

fn member_group(group: &Node) -> bool {
    group
        .children
        .iter()
        .any(|l| l.optional_number("member-level").is_some())
}

fn terminal_group(group: &Node) -> bool {
    group.boolean("building-terminal-lod", false)
}

fn reserve_group(group: &Node, reserved: &mut BTreeSet<String>) {
    if let Some(ids) = group.text("covers") {
        reserved.extend(ids.split_whitespace().map(str::to_owned));
        for level in &group.children {
            if let Some(parts) = level.text("parts") {
                reserved.extend(parts.split_whitespace().map(str::to_owned));
            }
        }
    }
}

fn reserve_descendants(elements: &[Node], reserved: &mut BTreeSet<String>) {
    let mut stack: Vec<_> = elements.iter().map(|node| (node, false)).collect();
    while let Some((node, ancestor_covered)) = stack.pop() {
        let covered = ancestor_covered || reserved.contains(&node.id);
        if ancestor_covered {
            reserved.insert(node.id.clone());
        }
        stack.extend(node.children.iter().map(|child| (child, covered)));
    }
}

fn overlaps(group: &Node, reserved: &BTreeSet<String>) -> bool {
    group
        .text("covers")
        .is_some_and(|ids| ids.split_whitespace().any(|id| reserved.contains(id)))
        || group
            .children
            .iter()
            .filter_map(|level| level.text("parts"))
            .any(|parts| parts.split_whitespace().any(|id| reserved.contains(id)))
}

fn remove_parts(elements: &mut Vec<Node>, removed: &BTreeSet<String>) {
    elements.retain_mut(|node| {
        if removed.contains(&node.id) {
            return false;
        }
        remove_parts(&mut node.children, removed);
        true
    });
}

/// Authored assemblies win over inferred groups. Keep smaller member-derived
/// groups ahead of a competing terminal replacement.
pub(super) fn respect_authored_groups(document: &mut Document, generated: &mut Vec<Node>) {
    let automatic = |group: &Node| member_group(group) || terminal_group(group);
    if !generated.iter().any(automatic) {
        return;
    }
    let mut reserved = BTreeSet::new();
    for group in document
        .metadata
        .iter()
        .chain(generated.iter().filter(|g| !automatic(g)))
    {
        reserve_group(group, &mut reserved);
    }
    reserve_descendants(&document.elements, &mut reserved);
    generated.retain(|group| !member_group(group) || !overlaps(group, &reserved));
    if !generated.iter().any(terminal_group) {
        return;
    }
    for group in generated.iter().filter(|group| member_group(group)) {
        reserve_group(group, &mut reserved);
    }
    reserve_descendants(&document.elements, &mut reserved);
    let mut removed = BTreeSet::new();
    generated.retain(|group| {
        if !terminal_group(group) || !overlaps(group, &reserved) {
            return true;
        }
        for parts in group
            .children
            .iter()
            .filter_map(|level| level.text("parts"))
        {
            removed.extend(parts.split_whitespace().map(str::to_owned));
        }
        false
    });
    if !removed.is_empty() {
        remove_parts(&mut document.elements, &removed);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn authored_coverage_removes_the_overlapping_terminal_and_its_item() {
        let mut document = superspec_aml::architecture::parse(
            r#"
          <architecture version="1" id="street">
            <group id="scene">
              <group id="office">
                <box id="wall" width="2" depth="1" height="1"/>
                <visual-mesh id="terminal" src="terminal.glb"/>
              </group>
              <visual-mesh id="custom" src="custom.glb"/>
            </group>
            <assembly-lod id="authored" host="scene" covers="office">
              <lod distance="60" parts="custom"/>
            </assembly-lod>
          </architecture>"#,
        )
        .unwrap();
        let mut terminal = generated(
            &document.root,
            "assembly-lod",
            "automatic".into(),
            [
                ("host", text("office")),
                ("covers", text("wall")),
                ("building-terminal-lod", Value::Boolean(true)),
            ],
        );
        terminal.children.push(generated(
            &document.root,
            "lod",
            String::new(),
            [
                ("parts", text("terminal")),
                ("distance", Value::Number(120.)),
            ],
        ));
        let mut generated = vec![terminal];
        respect_authored_groups(&mut document, &mut generated);
        assert!(generated.is_empty());
        assert_eq!(document.elements[0].children[0].children.len(), 1);
        assert_eq!(document.elements[0].children[0].children[0].id, "wall");
        assert_eq!(document.elements[0].children[1].id, "custom");
    }

    #[test]
    fn prefab_places_its_replacement_in_the_building_frame() {
        let source = r#"<architecture version="1" id="street"><object id="office" src="example.prefab.json" rotation="0 0 90"/></architecture>"#;
        let mut document = superspec_aml::architecture::parse(source).unwrap();
        let asset = br#"{"format":"studiospec-prefab","version":1,"root":{"id":"kit","components":[{"id":"distance","type":"render.lod","config":{"near":["entry-planter"],"far":"proxy","distance":45}}],"children":[{"id":"entry-planter","components":[{"id":"visual","type":"render.model","config":{"src":"./planter.geometry.json"}}]},{"id":"proxy","transform":{"position":[1,2,3],"rotation":[0,0,90]},"components":[{"id":"visual","type":"render.model","config":{"src":"./distant.geometry.json"}}]}]}}"#;
        crate::studiospec::prefabs::expand(&mut document, &|key| {
            assert_eq!(key, "example.prefab.json");
            Ok(Vec::from(asset.as_slice()).into())
        })
        .unwrap();
        let authored = &document.metadata[0];
        assert_eq!(authored.kind, "assembly-lod");
        assert_eq!(
            authored.text("covers"),
            Some("office/__root/entry-planter/visual")
        );
        assert_eq!(
            authored.children[0].text("parts"),
            Some("office/__root/proxy/visual")
        );
        let replacement = &document.elements[0].children[0].children[1];
        assert_eq!(
            replacement.children[0].text("src"),
            Some("distant.geometry.json")
        );
        assert_eq!(replacement.vector("position", [0.; 3]), [1., 2., 3.]);
        assert_eq!(
            document.elements[0].vector("rotation", [0.; 3]),
            [0., 0., 90.]
        );
    }
}
