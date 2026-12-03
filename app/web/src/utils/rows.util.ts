// Rows of a table, ordered.

/**
 * D420: a page of a table sorted by a column, numbers as numbers and words as words, empty last; only where the whole
 * answer is on the page (sorting one page of many would mislead). Pure.
 */
export function sortRows<T>(rows: readonly T[], valueOf: (row: T) => unknown, direction: 'asc' | 'desc'): T[] {
  const sign = direction === 'asc' ? 1 : -1;
  return [...rows].sort((x, y) => {
    const a = valueOf(x);
    const b = valueOf(y);
    const emptyA = a === null || a === undefined || a === '';
    const emptyB = b === null || b === undefined || b === '';
    if (emptyA || emptyB) return emptyA === emptyB ? 0 : emptyA ? 1 : -1;
    if (typeof a === 'number' && typeof b === 'number') return sign * (a - b);
    return sign * String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' });
  });
}
