//! Raster assembly for offline material atlases with fixed, authored tile coordinates.
use super::image_ops::resize_to;
use superspec_codec::image::Image;

pub(crate) struct GridAtlas<const CHANNELS: usize> {
    pub(crate) maps: [Image; CHANNELS],
    cell: usize,
    columns: usize,
    rows: usize,
    gutter: usize,
}

impl<const CHANNELS: usize> GridAtlas<CHANNELS> {
    pub(crate) fn new(
        [columns, rows]: [usize; 2],
        cell: usize,
        gutter: usize,
        fill: [[u8; 4]; CHANNELS],
    ) -> Result<Self, String> {
        let width = columns.saturating_mul(cell);
        let height = rows.saturating_mul(cell);
        if columns == 0
            || rows == 0
            || cell <= gutter.saturating_mul(2)
            || width.saturating_mul(height) > superspec_types::limits::MAX_IMAGE_BYTES / 4
        {
            return Err("Atlas grid dimensions or gutter exceed their limits.".into());
        }
        Ok(Self {
            cell,
            maps: fill.map(|pixel| Image {
                width,
                height,
                rgba: pixel.repeat(width * height),
                mime: "image/png",
            }),
            columns,
            rows,
            gutter,
        })
    }

    pub(crate) fn map(
        &mut self,
        channel: usize,
        tile: usize,
        source: &Image,
        transform: impl Fn([u8; 4]) -> [u8; 4],
    ) -> Result<(), String> {
        if tile >= self.columns * self.rows {
            return Err("Atlas tile is outside its layout.".into());
        }
        let map = self
            .maps
            .get_mut(channel)
            .ok_or("Atlas channel is outside its layout.")?;
        let cell = self.cell;
        let inner = cell - 2 * self.gutter;
        if source.height.saturating_mul(inner) > 16 * 1024 * 1024 {
            return Err("Atlas resizing exceeds its intermediate pixel budget.".into());
        }
        let resized = resize_to(source, inner, inner);
        let (left, top) = (tile % self.columns * cell, tile / self.columns * cell);
        for y in 0..cell {
            for x in 0..cell {
                let sx = x.saturating_sub(self.gutter).min(inner - 1);
                let sy = y.saturating_sub(self.gutter).min(inner - 1);
                let offset = (sy * inner + sx) * 4;
                let pixel = transform(resized[offset..offset + 4].try_into().unwrap());
                let offset = ((top + y) * map.width + left + x) * 4;
                map.rgba[offset..offset + 4].copy_from_slice(&pixel);
            }
        }
        Ok(())
    }
}
