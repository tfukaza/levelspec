//! Bounded JSON headers and binary payloads over the native delivery pipes.
use serde::Serialize;
use std::io::{self, BufReader, BufWriter, Read, StdinLock, Write};

const MAX_HEADER: usize = 16 * 1024;

pub fn run(
    name: &str,
    mut handle: impl FnMut(
        &mut BufReader<StdinLock<'_>>,
        &mut Vec<u8>,
    ) -> Result<(Vec<u8>, Vec<u8>), String>,
) -> Result<(), String> {
    let io_error = |error: io::Error| error.to_string();
    let mut input = BufReader::new(io::stdin().lock());
    let mut output = BufWriter::new(io::stdout().lock());
    let mut length = [0; 4];
    let mut scratch = Vec::new();
    while input.read(&mut length[..1]).map_err(io_error)? != 0 {
        input.read_exact(&mut length[1..]).map_err(io_error)?;
        let length = u32::from_le_bytes(length) as usize;
        if !(1..=MAX_HEADER).contains(&length) {
            return Err(format!(
                "Invalid {} request header length.",
                name.to_ascii_lowercase()
            ));
        }
        scratch.resize(length, 0);
        input.read_exact(&mut scratch).map_err(io_error)?;
        let (header, payload) = handle(&mut input, &mut scratch)?;
        output.write_all(&header).map_err(io_error)?;
        output.write_all(&payload).map_err(io_error)?;
        output.flush().map_err(io_error)?;
    }
    Ok(())
}

pub fn reply(name: &str, description: &impl Serialize) -> Result<Vec<u8>, String> {
    let mut header = vec![0; 4];
    serde_json::to_writer(&mut header, description).map_err(|error| error.to_string())?;
    let length = header.len() - 4;
    if length > MAX_HEADER {
        return Err(format!("{name} reply header exceeds its byte budget."));
    }
    header[..4].copy_from_slice(&(length as u32).to_le_bytes());
    Ok(header)
}
