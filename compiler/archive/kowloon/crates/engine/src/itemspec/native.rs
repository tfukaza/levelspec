//! Typed arguments and deterministic streams for native ItemSpec generators.
use super::definition::Values;
use serde_json::Value;
use superspec_geometry::V3;
use superspec_types::{color::srgb, rng::SeededRng};

/// Reads one generator's parameters with defaults, refusing unknown names.
pub(crate) struct Arguments<'a> {
    name: &'a str,
    values: &'a Values,
    known: Vec<&'static str>,
}
impl<'a> Arguments<'a> {
    pub fn new(name: &'a str, values: &'a Values) -> Self {
        Self {
            name,
            values,
            known: vec![],
        }
    }
    pub fn name(&self) -> &str {
        self.name
    }
    pub fn number(&mut self, key: &'static str, default: f64) -> Result<f64, String> {
        Ok(self.optional_number(key)?.unwrap_or(default))
    }
    pub fn optional_number(&mut self, key: &'static str) -> Result<Option<f64>, String> {
        self.known.push(key);
        match self.values.get(key) {
            None => Ok(None),
            Some(value) => value
                .as_f64()
                .filter(|v| v.is_finite() && v.abs() <= 1e4)
                .map(Some)
                .ok_or_else(|| format!("{}: {key} must be a bounded number.", self.name)),
        }
    }
    /// A number that must lie in `range`.
    pub fn bounded(
        &mut self,
        key: &'static str,
        default: f64,
        range: std::ops::RangeInclusive<f64>,
    ) -> Result<f64, String> {
        let value = self.number(key, default)?;
        if range.contains(&value) {
            Ok(value)
        } else {
            Err(format!(
                "{}: {key} must lie in {}..{}.",
                self.name,
                range.start(),
                range.end()
            ))
        }
    }
    /// A whole number that must lie in `range`.
    pub fn integer(
        &mut self,
        key: &'static str,
        default: usize,
        range: std::ops::RangeInclusive<usize>,
    ) -> Result<usize, String> {
        let value = self.number(key, default as f64)?;
        if value.fract() == 0. && value >= 0. && range.contains(&(value as usize)) {
            Ok(value as usize)
        } else {
            Err(format!(
                "{}: {key} must be a whole number in {}..{}.",
                self.name,
                range.start(),
                range.end()
            ))
        }
    }
    pub fn boolean(&mut self, key: &'static str, default: bool) -> Result<bool, String> {
        self.known.push(key);
        match self.values.get(key) {
            None => Ok(default),
            Some(value) => value
                .as_bool()
                .ok_or_else(|| format!("{}: {key} must be a boolean.", self.name)),
        }
    }
    pub fn text(&mut self, key: &'static str, default: &str) -> Result<String, String> {
        Ok(self
            .optional_text(key)?
            .unwrap_or_else(|| default.to_owned()))
    }
    pub fn optional_text(&mut self, key: &'static str) -> Result<Option<String>, String> {
        self.known.push(key);
        match self.values.get(key) {
            None => Ok(None),
            Some(Value::String(text)) if text.len() <= 256 => Ok(Some(text.clone())),
            Some(_) => Err(format!("{}: {key} must be a short string.", self.name)),
        }
    }
    /// An `#rrggbb` sRGB color, returned in linear RGB for the generated material.
    pub fn color(&mut self, key: &'static str, default: &str) -> Result<V3, String> {
        let text = self.text(key, default)?;
        if text.len() == 7
            && text.starts_with('#')
            && text[1..].chars().all(|c| c.is_ascii_hexdigit())
        {
            Ok(srgb(&text))
        } else {
            Err(format!("{}: {key} must be an #rrggbb color.", self.name))
        }
    }
    /// One of `options`, deserialized into the fixture's own choice type.
    pub fn choice<T: serde::de::DeserializeOwned>(
        &mut self,
        key: &'static str,
        default: &str,
        options: &[&str],
    ) -> Result<T, String> {
        let text = self.text(key, default)?;
        if !options.contains(&text.as_str()) {
            return Err(format!(
                "{}: {key} must be one of {}.",
                self.name,
                options.join(", ")
            ));
        }
        serde_json::from_value(Value::String(text))
            .map_err(|e| format!("{}: {key}: {e}", self.name))
    }
    /// The fixture's identity text: `seed` as text or number, prefixed by the generator name.
    pub fn seed(&mut self) -> Result<String, String> {
        Ok(self
            .optional_seed("seed")?
            .unwrap_or_else(|| format!("{}/0", self.name)))
    }
    pub(crate) fn optional_seed(
        &mut self,
        parameter: &'static str,
    ) -> Result<Option<String>, String> {
        self.known.push(parameter);
        let seed = match self.values.get(parameter) {
            None => return Ok(None),
            Some(Value::String(text)) if text.len() <= 256 => text.clone(),
            Some(Value::Number(number)) => number.to_string(),
            Some(_) => {
                return Err(format!(
                    "{}: {parameter} must be text or a number.",
                    self.name
                ));
            }
        };
        Ok(Some(format!("{}/{seed}", self.name)))
    }
    /// The fixture's random stream, from [`Self::seed`].
    pub fn rng(&mut self) -> Result<SeededRng, String> {
        Ok(SeededRng::from_text(&self.seed()?))
    }
    /// Fails on any parameter the generator did not read.
    pub fn finish(&self) -> Result<(), String> {
        match self
            .values
            .keys()
            .find(|key| !self.known.contains(&key.as_str()))
        {
            Some(key) => Err(format!(
                "{}: unknown parameter {key}; it reads {}.",
                self.name,
                self.known.join(", ")
            )),
            None => Ok(()),
        }
    }
}
