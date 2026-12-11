import { runMaterials } from "./materials-cli.mjs";

export const rectangleAtlasCommand = "layout-rectangle-atlas";

/** Preserve the authored page and crop order with a native layout or an older installed CLI. */
export async function layoutRectangles(cells, limit, alignment, executable) {
  if (!executable) {
    // Keep structural admission aligned with the native command on frozen tools.
    const maxCells = 16_384, maxEdge = 16_384;
    if (cells.length > maxCells) throw Error(`Rectangular atlas accepts up to ${maxCells} cells.`);
    if (!validExtent(limit, maxEdge) || !validExtent(alignment, limit) || limit % alignment !== 0)
      throw Error("Invalid rectangular atlas page limit or alignment.");
    for (const [index, { width, height, class: pageClass }] of cells.entries()) {
      if (!validExtent(width, limit) || !validExtent(height, limit))
        throw Error(`Rectangular atlas cell ${index} (${width} × ${height}) does not fit its page.`);
      if (!Number.isInteger(pageClass) || pageClass < 0 || pageClass > 255)
        throw Error(`Invalid rectangular atlas cell ${index} class.`);
    }
    return legacyLayout(cells, limit, alignment);
  }
  const request = JSON.stringify({ cells, limit, alignment });
  const pages = JSON.parse(await runMaterials(executable, [rectangleAtlasCommand], request));
  if (!Array.isArray(pages)) throw Error("Invalid native rectangular atlas pages.");
  const placed = new Set();
  for (const page of pages) {
    if (!alignedEdge(page?.width, limit, alignment) || !alignedEdge(page?.height, limit, alignment)
      || !Array.isArray(page.items) || !page.items.length) throw Error("Invalid native rectangular atlas page.");
    const first = cells[page.items[0]?.cell];
    for (const item of page.items) {
      const cell = cells[item?.cell];
      if (!Number.isInteger(item?.cell) || !cell || cell.class !== first?.class || placed.has(item.cell)
        || !Number.isInteger(item.x) || !Number.isInteger(item.y) || item.x < 0 || item.y < 0
        || item.x + cell.width > page.width || item.y + cell.height > page.height)
        throw Error("Invalid native rectangular atlas placement.");
      placed.add(item.cell);
    }
  }
  if (placed.size !== cells.length) throw Error("Incomplete native rectangular atlas layout.");
  return pages;
}

function alignedEdge(edge, limit, alignment) {
  return validExtent(edge, limit) && edge % alignment === 0;
}

function validExtent(value, limit) {
  return Number.isInteger(value) && value > 0 && value <= limit;
}

// Frozen release tools can still publish the same authored charts.
function legacyLayout(cells, limit, alignment) {
  const pages = [];
  for (const [index, { width, height, class: pageClass }] of cells.entries()) {
    let best, score = Infinity, pageIndex = -1;
    for (const [i, page] of pages.entries()) {
      if (page.pageClass !== pageClass) continue;
      for (const rect of page.free) {
        if (rect.w < width || rect.h < height) continue;
        const dx = rect.w - width, dy = rect.h - height;
        const remaining = Math.min(dx, dy) * limit + Math.max(dx, dy);
        if (remaining < score) {
          best = rect;
          score = remaining;
          pageIndex = i;
        }
      }
    }
    if (!best) {
      pageIndex = pages.length;
      best = { x: 0, y: 0, w: limit, h: limit };
      pages.push({ free: [best], items: [], width: 0, height: 0, pageClass });
    }
    const page = pages[pageIndex], { x, y } = best;
    page.items.push({ cell: index, x, y });
    const right = x + width, bottom = y + height;
    page.width = Math.max(page.width, right);
    page.height = Math.max(page.height, bottom);
    const next = [];
    for (const rect of page.free) {
      if (x >= rect.x + rect.w || y >= rect.y + rect.h || right <= rect.x || bottom <= rect.y) {
        next.push(rect);
        continue;
      }
      if (rect.x < x) next.push({ ...rect, w: x - rect.x });
      if (rect.y < y) next.push({ ...rect, h: y - rect.y });
      if (right < rect.x + rect.w) next.push({ ...rect, x: right, w: rect.x + rect.w - right });
      if (bottom < rect.y + rect.h) next.push({ ...rect, y: bottom, h: rect.y + rect.h - bottom });
    }
    page.free = next.filter((rect, i) => !next.some((other, j) => j !== i
      && rect.x >= other.x && rect.y >= other.y
      && rect.x + rect.w <= other.x + other.w && rect.y + rect.h <= other.y + other.h
      && (rect.x !== other.x || rect.y !== other.y || rect.w !== other.w || rect.h !== other.h || j < i)));
  }
  const align = edge => Math.ceil(edge / alignment) * alignment;
  return pages.map(({ items, width, height }) => ({ items, width: align(width), height: align(height) }));
}
