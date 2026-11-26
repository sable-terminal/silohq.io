// Placing widgets on an app page's 12-column grid as the editor drags them (spec 35.2): a widget's
// place is its column, row and spans, clamped to the definition's bounds; a widget dropped onto
// others pushes them down below it, and those push what they land on, so nothing overlaps and
// nothing the author placed moves sideways. The definition keeps widgets in reading order (row,
// then column), which is the order a screen reader and the keyboard meet them.

/** Column, row, column span, row span: as the definition holds a widget's place. */
export type Rect = readonly [number, number, number, number];

export const COLUMNS = 12;
export const MAX_ROW = 200;
export const MAX_SPAN = 50;
/** A grid row's height in pixels, as grid.view.module.css draws it. */
export const ROW_PX = 48;

/** A place within the definition's bounds: a column span never runs past the twelfth column. */
export function clamp([c, r, w, h]: Rect): Rect {
  const width = Math.min(Math.max(1, Math.round(w)), COLUMNS);
  const col = Math.min(Math.max(1, Math.round(c)), COLUMNS - width + 1);
  return [col, Math.min(Math.max(1, Math.round(r)), MAX_ROW), width, Math.min(Math.max(1, Math.round(h)), MAX_SPAN)];
}

export const overlaps = (a: Rect, b: Rect) => a[0] < b[0] + b[2] && b[0] < a[0] + a[2] && a[1] < b[1] + b[3] && b[1] < a[1] + a[3];

/** Reading order: row, then column. */
const reading = <T extends { grid: Rect }>(a: T, b: T) => a.grid[1] - b.grid[1] || a.grid[0] - b.grid[0];

/**
 * The page with one widget at a new place: whatever it lands on is pushed down below it, nearest
 * first, and so on, in reading order afterwards. A widget not in the list is placed as new.
 */
export function place<T extends { id: string; grid: Rect }>(widgets: readonly T[], moved: T): T[] {
  const at = { ...moved, grid: clamp(moved.grid) };
  const settled: T[] = [at];
  const rest = widgets.filter((w) => w.id !== moved.id).sort(reading);
  for (const w of rest) {
    let grid = w.grid;
    // Down until it overlaps nothing settled before it; every push is below what it hit.
    for (let hit = settled.find((s) => overlaps(s.grid, grid)); hit !== undefined; hit = settled.find((s) => overlaps(s.grid, grid))) {
      grid = [grid[0], hit.grid[1] + hit.grid[3], grid[2], grid[3]];
    }
    settled.push(grid === w.grid ? w : { ...w, grid: clamp(grid) });
  }
  return settled.sort(reading);
}

/** The first free row below every widget: where a widget added without a place goes. */
export const nextRow = (widgets: readonly { grid: Rect }[]) => Math.min(MAX_ROW, Math.max(1, ...widgets.map((w) => w.grid[1] + w.grid[3])));

/** A grid's measures on screen, read from the element that draws it. */
export interface Metrics { left: number; top: number; colStep: number; rowStep: number }

export function metricsOf(grid: HTMLElement): Metrics {
  const box = grid.getBoundingClientRect();
  const style = getComputedStyle(grid);
  const colGap = Number.parseFloat(style.columnGap) || 0;
  const rowGap = Number.parseFloat(style.rowGap) || 0;
  return { left: box.left, top: box.top, colStep: (box.width - colGap * (COLUMNS - 1)) / COLUMNS + colGap, rowStep: ROW_PX + rowGap };
}

/** Whole cells moved for a pointer moved this far. */
export const cellsMoved = (dx: number, dy: number, m: Metrics): [number, number] => [Math.round(dx / m.colStep), Math.round(dy / m.rowStep)];

/** The cell under a point on screen. */
export const cellAt = (x: number, y: number, m: Metrics): [number, number] => [Math.floor((x - m.left) / m.colStep) + 1, Math.floor((y - m.top) / m.rowStep) + 1];
