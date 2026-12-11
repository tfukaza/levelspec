//! Native font acquisition and cache publication for the theme's lettering recipe.
use reqwest::blocking::Client;
use skrifa::Font;
use std::{
    fs,
    io::{ErrorKind, Read},
    path::Path,
    time::Duration,
};
use superspec_engine::materialspec::authoring::FontSpec;

const FONT_SOURCE: &str = "https://raw.githubusercontent.com/google/fonts/main/ofl";
const FONT_BYTES_LIMIT: u64 = 32 * 1024 * 1024;

fn bounded_bytes(source: impl Read) -> Result<Vec<u8>, String> {
    crate::files::take_bounded(source, FONT_BYTES_LIMIT as usize).map_err(|failure| match failure {
        crate::files::Bounded::Io(e) => e.to_string(),
        crate::files::Bounded::Exceeded => "Font exceeds 32 MiB.".into(),
    })
}

fn cache_font(directory: &Path, file: &Path, data: &[u8]) -> Result<(), String> {
    fs::create_dir_all(directory).map_err(|e| e.to_string())?;
    crate::files::replace(file, data)
}

fn load_font(font: FontSpec, directory: &Path, client: &Client) -> Result<Font, String> {
    let file = directory.join(font.filename);
    let font_source = match fs::File::open(&file) {
        Ok(reader) => Font::new(bounded_bytes(reader)?, 0)
            .ok_or_else(|| format!("Invalid font {}", file.display()))?,
        Err(error) if error.kind() == ErrorKind::NotFound => {
            let filename = font.filename.replace('[', "%5B").replace(']', "%5D");
            let url = format!("{FONT_SOURCE}/{}/{filename}", font.folder);
            let response = client
                .get(url)
                .send()
                .and_then(|r| r.error_for_status())
                .map_err(|e| {
                    format!(
                        "Could not download {}: {e}. Place the font in {}.",
                        font.filename,
                        directory.display()
                    )
                })?;
            let data = bounded_bytes(response)?;
            let downloaded = Font::new(data.clone(), 0)
                .ok_or_else(|| format!("Invalid font {}", file.display()))?;
            cache_font(directory, &file, &data)?;
            downloaded
        }
        Err(error) => return Err(format!("{}: {error}", file.display())),
    };
    Ok(match font.weight {
        Some(weight) => font_source
            .instance_builder()
            .variations([("wght", weight)])
            .build(),
        None => font_source,
    })
}

pub(super) fn loader(directory: &Path) -> impl FnMut(FontSpec) -> Result<Font, String> + '_ {
    let mut client = None;
    move |spec| {
        if client.is_none() {
            client = Some(
                Client::builder()
                    .timeout(Duration::from_secs(45))
                    .build()
                    .map_err(|e| e.to_string())?,
            );
        }
        load_font(spec, directory, client.as_ref().unwrap())
    }
}
