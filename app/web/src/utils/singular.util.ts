// A kind of thing's one-of name, from its plural, as the organisation model's deriver makes it (UI polish, 8 Dec 2026:
// systems connected before the connector builder learned these rules named one of "Batches" a "Batche").

/** "Batches" → "Batch", "Categories" → "Category", "Statuses" → "Status", "Orders" → "Order". */
export function singularOf(plural: string): string {
  const w = plural.trim();
  if (/[^aeiou]ies$/i.test(w)) return `${w.slice(0, -3)}${w.at(-1) === 'S' ? 'Y' : 'y'}`;
  if (/(ss|us|is)$/i.test(w)) return w;
  if (/(sses|ches|shes|xes|zes|uses)$/i.test(w)) return w.slice(0, -2);
  return /s$/i.test(w) ? w.slice(0, -1) : w;
}

/**
 * The better one-of name where a type's was made by dropping its plural's last letter ("Batche" for "Batches"); undefined
 * when the name was chosen some other way, which is the organisation's to keep.
 */
export function betterSingular(displayName: string, pluralName: string): string | undefined {
  const plural = pluralName.trim();
  if (displayName.trim() !== plural.slice(0, -1)) return undefined;
  const better = singularOf(plural);
  return better !== displayName.trim() ? better : undefined;
}
