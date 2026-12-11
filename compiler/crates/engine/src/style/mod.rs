//! The style a scene is drawn in (`superspec_types::style`), resolved from its lighting record:
//! the shipped style the record names by key, or the look an older record states. A record that
//! does neither is photoreal, which hosts need not publish. Style assets live in `assets/` here
//! (the standard library) and in each theme's `assets/styles/`.

use superspec_types::lighting::Lighting;
use superspec_types::style::Style;

pub fn profile(key: &str, effects: &[&str]) -> Result<superspec_lightingspec::Resolved, String> {
    superspec_lightingspec::resolve(key, effects, superspec_catalog::text)
}

/// Link a profile using bundled libraries and the caller's project-local assets.
pub fn profile_with_assets(
    key: &str,
    effects: &[&str],
    assets: &dyn Fn(&str) -> Result<Vec<u8>, String>,
) -> Result<superspec_lightingspec::Resolved, String> {
    superspec_lightingspec::resolve_with(key, effects, |name| {
        if name.starts_with('@') {
            return superspec_catalog::text(name)
                .map(std::borrow::Cow::Borrowed)
                .ok_or_else(|| format!("No LightingSpec source {name}."));
        }
        String::from_utf8(assets(name)?)
            .map(std::borrow::Cow::Owned)
            .map_err(|_| format!("LightingSpec source {name} must be UTF-8."))
    })
}

/// The portable records Studio derives from either a LightingSpec reference or its inline inputs.
pub fn project_records(
    document: &serde_json::Value,
) -> Result<(Option<Lighting>, Option<Style>), String> {
    let explicit = superspec_model::lighting::of_project(document).map_err(|findings| {
        let findings: Vec<_> = findings.iter().map(ToString::to_string).collect();
        format!("Invalid lighting record: {}.", findings.join("; "))
    })?;
    let Some(reference) = document.get("lightingProfile") else {
        if document.get("lightingEffects").is_some() {
            return Err("Lighting effects need a lighting profile.".into());
        }
        let style = of_project(document, explicit.as_ref())?;
        return Ok((explicit, style));
    };
    let reference = reference
        .as_str()
        .ok_or("A lighting profile must be a catalog reference.")?;
    let effects: Vec<&str> = document
        .get("lightingEffects")
        .map(|value| {
            value
                .as_array()
                .ok_or("Lighting effects must be an array of catalog references.")?
                .iter()
                .map(|effect| {
                    effect
                        .as_str()
                        .ok_or("A lighting effect must be a catalog reference.")
                })
                .collect::<Result<Vec<_>, _>>()
        })
        .transpose()?
        .unwrap_or_default();
    let resolved = profile(reference, &effects)?;
    let lighting = explicit.unwrap_or(resolved.lighting);
    let style = if document.get("style").is_some() {
        of_project(document, Some(&lighting))?
    } else {
        Some(resolved.style)
    };
    Ok((Some(lighting), style))
}

/// The style `lighting` means; `None` for photoreal.
pub fn resolve(lighting: &Lighting) -> Result<Option<Style>, String> {
    match &lighting.style {
        Some(key) => superspec_catalog::style(key).map(Some),
        None => Ok(None),
    }
}

/// The style a Studio project document is drawn in: its own `style` field, stated whole, else
/// the one its lighting record names or states; `None` for photoreal. The native and Wasm
/// hosts both export a project's style by this.
pub fn of_project(
    document: &serde_json::Value,
    lighting: Option<&Lighting>,
) -> Result<Option<Style>, String> {
    if let Some(stated) = document.get("style") {
        let style: Style = serde_json::from_value(stated.clone())
            .map_err(|error| format!("Invalid style: {error}."))?;
        if let Some(invalid) = style.validate().first() {
            return Err(format!(
                "Invalid style: {}: {}.",
                invalid.field, invalid.message
            ));
        }
        return Ok(Some(style));
    }
    lighting.map(resolve).transpose().map(Option::flatten)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn industrial_lighting_profiles_share_transport_and_compose_independent_stages() {
        use superspec_types::style::{CastFilter, IndirectLook};
        for rig in ["day", "night"] {
            let photo = profile(&format!("@standard/photographic-{rig}.lighting.ts"), &[]).unwrap();
            let paint_key = format!("@standard/painterly-{rig}.lighting.ts");
            let painted = profile(&paint_key, &[]).unwrap();
            assert_eq!(photo.lighting, painted.lighting);
            assert_eq!(photo.style.indirect.look, IndirectLook::Smooth);
            assert_eq!(painted.style.indirect.look, IndirectLook::Smooth);
            assert_eq!(painted.style.shadow.cast, CastFilter::Painted);
            let brushed_gi = format!("@standard/effects/{rig}-brushed-gi.lighting.ts");
            let mixed = profile(&paint_key, &[brushed_gi.as_str()]).unwrap();
            assert_eq!(mixed.lighting, painted.lighting);
            assert_eq!(mixed.style.shadow, painted.style.shadow);
            assert_eq!(mixed.style.indirect.look, IndirectLook::Painted);
            assert_eq!(mixed.style.occlusion, painted.style.occlusion);
            assert_eq!(
                mixed.style.indirect.reflections,
                painted.style.indirect.reflections
            );
            assert!(mixed.dependencies.contains(&brushed_gi));

            let authored_profile = format!(
                "import {{ defineLighting }} from \"@superspec/lighting/v1\";\nexport default defineLighting({});",
                serde_json::json!({
                    "version": 1,
                    "rig": format!("@standard/rigs/{rig}.lighting.json"),
                    "effects": [brushed_gi, "@standard/effects/painted-cast.lighting.ts"],
                })
            );
            let restored = profile_with_assets(
                "authored.lighting.ts",
                &["@standard/effects/smooth-gi.lighting.ts"],
                &|_| Ok(authored_profile.as_bytes().to_vec()),
            )
            .unwrap();
            assert_eq!(restored.style.indirect.look, IndirectLook::Smooth);
            assert_eq!(restored.style.shadow.cast, CastFilter::Painted);
        }
        let profile = profile("@standard/photographic-night.lighting.ts", &[]).unwrap();
        assert!(profile.lighting.sun().is_none());
        let (lighting, style) = project_records(&serde_json::json!({"lightingProfile":"@standard/photographic-night.lighting.ts", "lightingEffects":["@standard/effects/painted-cast.lighting.ts"]})).unwrap();
        assert_eq!(lighting, Some(profile.lighting));
        assert_eq!(style.unwrap().shadow.cast, CastFilter::Painted);
    }

    #[test]
    fn portable_scene_records_admit_the_same_shared_fixtures() {
        let cases: Vec<serde_json::Value> =
            serde_json::from_str(include_str!("scene-records.fixture.json")).unwrap();
        for case in cases {
            let admitted = match case["kind"].as_str().unwrap() {
                "style" => {
                    of_project(&serde_json::json!({ "style": case["record"] }), None).is_ok()
                }
                "lighting" => {
                    superspec_model::lighting::from_json(&case["record"].to_string()).is_ok()
                }
                kind => panic!("unknown case {kind}"),
            };
            assert_eq!(admitted, case.get("findings").is_none(), "{}", case["name"]);
        }
    }

    #[test]
    fn a_record_s_style_is_the_one_it_names() {
        let mut lighting = Lighting::default();
        assert_eq!(resolve(&lighting), Ok(None));
        lighting.style = Some("@standard/illustration".into());
        let named = resolve(&lighting).unwrap().unwrap();
        assert_eq!(
            named.shadow.look,
            superspec_types::style::ShadowLook::Illustration
        );
        lighting.style = Some("@standard/missing".into());
        assert!(resolve(&lighting).is_err());
    }

    #[test]
    fn a_project_s_own_style_wins_over_the_one_its_record_names() {
        let named = Lighting {
            style: Some("@standard/illustration".into()),
            ..Lighting::default()
        };
        let own = serde_json::json!({"style": {"version": 1, "edges": {"outline": true}}});
        let style = of_project(&own, Some(&named)).unwrap().unwrap();
        assert!(style.edges.outline);
        assert_eq!(
            style.shadow.look,
            superspec_types::style::ShadowLook::Physical
        );
        let none = serde_json::json!({});
        assert_eq!(
            of_project(&none, Some(&named)).unwrap(),
            resolve(&named).unwrap()
        );
        assert_eq!(of_project(&none, None), Ok(None));
        let refused = serde_json::json!({"style": {"version": 1, "shadow": {"darkness": 3}}});
        assert_eq!(
            of_project(&refused, None),
            Err("Invalid style: shadow.darkness: must be between 0 and 1.".into())
        );
    }
}
