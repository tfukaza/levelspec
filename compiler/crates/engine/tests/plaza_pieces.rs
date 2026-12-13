//! Plaza edits through the kept scene pieces of a world session: each edit's packet must be the
//! packet a session that kept nothing sends for the same source, and an edit that leaves pieces
//! unchanged must answer them from the session's item memo.
use std::cell::RefCell;
use superspec_engine::{ItemStats, Session, studiospec::preview::Preview};

const KIT: &str = include_str!("../src/studiospec/assets/plaza.prefab.json");

fn catalog(name: &str) -> Result<Vec<u8>, String> {
    if name == "kit.prefab.json" {
        return Ok(KIT.as_bytes().to_vec());
    }
    let image = superspec_catalog::image_name(name).map(|file| format!("@standard/images/{file}"));
    let asset = superspec_catalog::asset(image.as_deref().unwrap_or(name))
        .ok_or_else(|| format!("Missing {name}"))?;
    std::fs::read(
        std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("src")
            .join(asset.source),
    )
    .map_err(|error| error.to_string())
}

/// A park of `count` plazas on a slab, with a tree and a lawn patch of their own.
fn park(count: usize, edited: &str) -> String {
    let plazas: Vec<String> = (0..count)
        .map(|index| {
            let (x, y) = ((index % 2) as f64 * 20., (index / 2) as f64 * 16.);
            let attributes = format!(
                r#"points="{x} {y}; {} {y}; {} {}; {x} {}" elevation="0.05" program="garden" density="standard" seed="{index}" use="plaza" thickness="0.05""#,
                x + 14.,
                x + 14.,
                y + 12.,
                y + 12.
            );
            format!(
                r#"  <floor id="plaza-{index}" src="kit.prefab.json" {}/>"#,
                if index == 0 { edited.to_owned() } else { attributes }
            )
        })
        .collect();
    format!(
        r##"<architecture version="1" id="park" name="Park" theme="modern-industrial">
  <material id="deck" role="wall-concrete" color="#8e939a" roughness="0.82"/>
  <profile id="outline" points="-4 -4; 60 -4; 60 40; -4 40"/>
  <slab id="ground" profile="outline" elevation="0" thickness="0.25" material="deck"/>
{}
  <foliage id="oak" src="@standard/trees/industrial-courtyard/painterly-young.tree.json" position="50 6 0"/>
  <foliage id="patch" src="@standard/grass/painted.grass.json" position="50 30 0.01" width="3" depth="2"/>
  <marker id="spawn" kind="spawn" position="-2 -2 0"/>
</architecture>"##,
        plazas.join("\n")
    )
}

/// The first plaza's attributes, with one of them changed.
fn first(points: &str, density: &str, seed: u32) -> String {
    format!(
        r#"points="{points}" elevation="0.05" program="garden" density="{density}" seed="{seed}" use="plaza" thickness="0.05""#
    )
}

const AT: &str = "0 0; 14 0; 14 12; 0 12";
const MOVED: &str = "1 0; 15 0; 15 12; 1 12";

fn preview() -> Preview {
    let mut preview = Preview::default();
    preview.draft_materials = true;
    preview.compact = true;
    // Whole scenes, each standing alone, so two sessions' packets compare byte for byte.
    preview.flat_draft = true;
    preview
}

fn reuse(stats: &ItemStats) -> u64 {
    stats.grass_hits + stats.plant_hits + stats.row_hits + stats.placed_hits
}

/// What an edit added to the counters. Counters only grow; a shrinking one reads as zero.
fn added(before: &ItemStats, now: &ItemStats) -> ItemStats {
    ItemStats {
        grass_hits: now.grass_hits.saturating_sub(before.grass_hits),
        grass_misses: now.grass_misses.saturating_sub(before.grass_misses),
        plant_hits: now.plant_hits.saturating_sub(before.plant_hits),
        plant_misses: now.plant_misses.saturating_sub(before.plant_misses),
        row_hits: now.row_hits.saturating_sub(before.row_hits),
        row_misses: now.row_misses.saturating_sub(before.row_misses),
        placed_hits: now.placed_hits.saturating_sub(before.placed_hits),
        placed_misses: now.placed_misses.saturating_sub(before.placed_misses),
        appended_bytes: now.appended_bytes.saturating_sub(before.appended_bytes),
        evicted: now.evicted.saturating_sub(before.evicted),
        ..*now
    }
}

/// Every counter of `now` is at least that of `before`.
fn grown(before: &ItemStats, now: &ItemStats) -> bool {
    [
        (before.grass_hits, now.grass_hits),
        (before.grass_misses, now.grass_misses),
        (before.plant_hits, now.plant_hits),
        (before.plant_misses, now.plant_misses),
        (before.row_hits, now.row_hits),
        (before.row_misses, now.row_misses),
        (before.placed_hits, now.placed_hits),
        (before.placed_misses, now.placed_misses),
        (before.appended_bytes, now.appended_bytes),
        (before.evicted, now.evicted),
    ]
    .iter()
    .all(|(before, now)| now >= before)
}

/// One world session, building each source and checking its packet against a session that
/// kept nothing.
struct Editor<'a> {
    session: Session,
    preview: Preview,
    revision: u32,
    read: &'a dyn Fn(&str) -> Result<Vec<u8>, String>,
}

impl<'a> Editor<'a> {
    fn new(read: &'a dyn Fn(&str) -> Result<Vec<u8>, String>) -> Self {
        Self {
            session: Session::default(),
            preview: preview(),
            revision: 0,
            read,
        }
    }

    /// The counters the edit added.
    fn check(&mut self, label: &str, source: &str) -> ItemStats {
        self.revision += 1;
        let before = self.session.cache_stats().items;
        let packet = self
            .preview
            .update(
                &self.session,
                source,
                self.revision,
                None,
                self.read,
                &|| false,
            )
            .unwrap_or_else(|error| panic!("{label}: {}", error.message));
        let now = self.session.cache_stats().items;
        let cold = preview()
            .update(
                &Session::default(),
                source,
                self.revision,
                None,
                self.read,
                &|| false,
            )
            .unwrap();
        assert!(
            packet == cold,
            "{label}: the packet differs from a session that kept nothing"
        );
        assert!(grown(&before, &now), "{label}: the counters only grow");
        added(&before, &now)
    }
}

fn edits(count: usize, sources: &[(&str, String)]) -> Vec<ItemStats> {
    let mut editor = Editor::new(&catalog);
    sources
        .iter()
        .map(|(label, source)| editor.check(&format!("{count} plazas, {label}"), source))
        .collect()
}

fn plaza_edits(count: usize) {
    let open = park(count, &first(AT, "standard", 0));
    let sources = [
        ("open", open.clone()),
        ("seed", park(count, &first(AT, "standard", 7))),
        ("restore", open.clone()),
        ("density", park(count, &first(AT, "dense", 0))),
        ("restore", open.clone()),
        ("move", park(count, &first(MOVED, "standard", 0))),
        ("restore", open),
    ];
    let added = edits(count, &sources);
    assert!(
        reuse(&added[1]) > 0,
        "{count} plazas: the seed edit reuses pieces it left unchanged"
    );
    assert!(
        reuse(&added[2]) > 0,
        "{count} plazas: restoring the seed reuses the pieces kept from the open"
    );
    assert!(added.iter().all(|stats| stats.pieces > 0));
}

#[test]
fn edits_of_one_plaza_send_the_packet_of_their_source() {
    plaza_edits(1);
}

#[test]
fn edits_of_one_of_four_plazas_send_the_packet_of_their_source() {
    plaza_edits(4);
}

/// With no room for pieces, each build keeps only what it used: the next build that changes
/// them builds them again, and every packet is still the packet of its source.
#[test]
fn edits_within_a_budget_of_nothing_send_the_packet_of_their_source() {
    for budget in [0, 1] {
        let mut editor = Editor::new(&catalog);
        // Set before the first build, before the catalog session exists.
        editor.session.set_item_piece_budget(budget);
        let open = park(2, &first(AT, "standard", 0));
        editor.check("open", &open);
        let seed = editor.check("seed", &park(2, &first(AT, "standard", 7)));
        let restore = editor.check("restore", &open);
        assert!(
            seed.evicted + restore.evicted > 0,
            "budget {budget} drops pieces"
        );
        editor.check(
            "paving",
            &open.replace(r#"use="plaza""#, r#"use="plaza" paving="quay-stripe""#),
        );
        editor.check("restore", &open);
    }
}

/// Text inserted above the plaza moves every source range after it: kept pieces follow.
#[test]
fn a_source_move_alone_sends_the_ranges_of_the_source() {
    let mut editor = Editor::new(&catalog);
    let open = park(2, &first(AT, "standard", 0));
    editor.check("open", &open);
    let shifted = open.replace(
        r#"  <floor id="plaza-0""#,
        r#"  <!-- the first plaza,
       moved down two lines -->
  <floor id="plaza-0""#,
    );
    // A move alone may be answered without building items again; either way the packet is
    // the cold build's, ranges included.
    let alone = editor.check("comment above the plaza", &shifted);
    assert_eq!(
        alone.plant_misses + alone.row_misses + alone.placed_misses,
        0
    );
    editor.check("comment removed", &open);
    // With the other plaza edited the world is built again, and the first plaza's kept pieces
    // enter at their moved ranges.
    let other = |source: &str| source.replace(r#"seed="1""#, r#"seed="9""#);
    let moved = editor.check("comment above, other plaza edited", &other(&shifted));
    assert!(
        reuse(&moved) > 0,
        "the moved plaza's pieces are kept: {moved:?}"
    );
    editor.check("comment removed, other plaza edited", &other(&open));
}

const LAWN: &str = "lawn.grass.json";

/// A project-local lawn, so its definition is read through the session's assets.
fn garden(width: &str) -> String {
    park(1, &first(AT, "standard", 0)).replace(
        "  <marker id=\"spawn\"",
        &format!(
            "  <foliage id=\"lawn\" src=\"{LAWN}\" position=\"50 34 0.01\" width=\"{width}\" depth=\"2\"/>\n  <marker id=\"spawn\""
        ),
    )
}

#[test]
fn grass_edits_build_the_lawn_again_and_restores_match_their_source() {
    let painted =
        String::from_utf8(catalog("@standard/grass/painted.grass.json").unwrap()).unwrap();
    let definition = RefCell::new(painted.clone());
    let read = |name: &str| {
        if name == LAWN {
            Ok(definition.borrow().clone().into_bytes())
        } else {
            catalog(name)
        }
    };
    let mut editor = Editor::new(&read);
    editor.check("open", &garden("3"));
    let wider = editor.check("patch widened", &garden("4"));
    assert!(wider.grass_misses > 0, "a new site builds the lawn again");
    editor.check("patch restored", &garden("3"));
    // The same site with another definition text, then the original again.
    *definition.borrow_mut() = format!("{painted}\n");
    let edited = editor.check("definition edited", &garden("3"));
    assert!(edited.grass_misses > 0 && edited.grass_hits == 0);
    *definition.borrow_mut() = painted;
    let restored = editor.check("definition restored", &garden("3"));
    assert!(restored.grass_misses > 0);
}

/// Clearing a session keeps its piece budget and its counters.
#[test]
fn a_cleared_session_keeps_its_budget_and_counters() {
    let mut editor = Editor::new(&catalog);
    editor.session.set_item_piece_budget(1);
    let open = park(2, &first(AT, "standard", 0));
    let seed = park(2, &first(AT, "standard", 7));
    editor.check("open", &open);
    let before = editor.check("seed", &seed).evicted;
    assert!(before > 0);
    let counted = editor.session.cache_stats().items;
    editor.session.clear().unwrap();
    let cleared = editor.session.cache_stats().items;
    assert!(grown(&counted, &cleared), "clearing keeps the counters");
    assert_eq!(cleared.pieces, 0);
    editor.check("open after clear", &open);
    let after = editor.check("seed after clear", &seed);
    assert!(after.evicted > 0, "the budget still holds after a clear");
}
