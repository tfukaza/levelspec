//! Browser acceptance artifact only; never linked into the production compiler or editor.
#[cfg(target_arch = "wasm32")]
#[wasm_bindgen::prelude::wasm_bindgen]
extern "C" {
    #[wasm_bindgen(js_namespace = console, js_name = error)]
    fn report_panic(message: &str);
}

#[cfg(target_arch = "wasm32")]
#[wasm_bindgen::prelude::wasm_bindgen(start)]
pub fn install_panic_hook() {
    std::panic::set_hook(Box::new(|panic| report_panic(&panic.to_string())));
}

#[cfg(target_arch = "wasm32")]
#[allow(dead_code, unused_imports)]
#[path = "../../../crates/engine/tests/material_program.rs"]
mod material_program;

#[cfg(target_arch = "wasm32")]
#[wasm_bindgen::prelude::wasm_bindgen]
pub fn material_program_result() -> Vec<u8> {
    material_program::reference_program_result()
}

#[cfg(target_arch = "wasm32")]
#[allow(dead_code, unused_imports)]
#[path = "../../../crates/engine/tests/material_ts.rs"]
mod material_ts;

#[cfg(target_arch = "wasm32")]
#[wasm_bindgen::prelude::wasm_bindgen]
pub fn material_ts_result() -> Vec<u8> {
    material_ts::typescript_program_result()
}

#[cfg(target_arch = "wasm32")]
#[allow(dead_code, unused_imports)]
#[path = "../../../crates/engine/tests/material_live.rs"]
mod material_live;

#[cfg(target_arch = "wasm32")]
#[wasm_bindgen::prelude::wasm_bindgen]
pub fn material_live_result() -> Vec<u8> {
    material_live::live_program_result()
}

#[cfg(target_arch = "wasm32")]
#[allow(dead_code, unused_imports)]
#[path = "../../../crates/engine/tests/material_primitives.rs"]
mod material_primitives;

#[cfg(target_arch = "wasm32")]
#[wasm_bindgen::prelude::wasm_bindgen]
pub fn material_kowloon_result() -> Vec<u8> {
    material_primitives::kowloon_program_result()
}

#[cfg(target_arch = "wasm32")]
#[allow(dead_code, unused_imports)]
#[path = "../../../crates/engine/tests/material_features.rs"]
mod material_features;

#[cfg(target_arch = "wasm32")]
#[wasm_bindgen::prelude::wasm_bindgen]
pub fn check_material_features() -> bool {
    material_features::check_large_feature_indices();
    true
}

#[cfg(target_arch = "wasm32")]
#[path = "../../../crates/engine/tests/support/procedural_scene.rs"]
mod procedural;

#[cfg(target_arch = "wasm32")]
#[wasm_bindgen::prelude::wasm_bindgen]
pub fn procedural_scene_packet() -> Vec<u8> {
    procedural::scene().packet()
}
