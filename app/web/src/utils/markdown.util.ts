// Markdown read into blocks (UI polish, 8 Dec 2026): headings, paragraphs, lists nested by indent, tables, quotes, rules
// and fenced code, as people and Silo write them. Drawn by components/markdown.component.tsx; never turned into HTML.

export type Block =
  | { kind: 'heading'; level: number; text: string }
  | { kind: 'paragraph'; text: string }
  | { kind: 'list'; ordered: boolean; items: { text: string; children: Block[] }[] }
  | { kind: 'table'; head: string[]; rows: string[][] }
  | { kind: 'quote'; text: string }
  | { kind: 'code'; text: string; language?: string }
  | { kind: 'rule' };

const LIST = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const indentOf = (line: string) => line.length - line.trimStart().length;
const cells = (line: string) => line.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());

/** The list starting at a line, its items' continuation lines and deeper lists gathered; and where it ends. */
function readList(lines: string[], start: number): { block: Block; next: number } {
  const first = LIST.exec(lines[start]!)!;
  const base = indentOf(lines[start]!);
  const ordered = /\d/.test(first[2]!);
  const items: { text: string; children: Block[] }[] = [];
  let i = start;
  while (i < lines.length) {
    const line = lines[i]!;
    const m = LIST.exec(line);
    if (m !== null && indentOf(line) === base) {
      items.push({ text: m[3]!, children: [] });
      i += 1;
      continue;
    }
    if (line.trim() === '') {
      // A blank line ends the list unless the list goes on after it.
      const after = lines[i + 1];
      if (after !== undefined && LIST.test(after) && indentOf(after) >= base) { i += 1; continue; }
      break;
    }
    if (indentOf(line) > base && items.length > 0) {
      // Deeper: a nested list, or the item's text going on.
      const sub: string[] = [];
      while (i < lines.length && lines[i]!.trim() !== '' && indentOf(lines[i]!) > base) { sub.push(lines[i]!); i += 1; }
      const last = items.at(-1)!;
      if (LIST.test(sub[0]!)) last.children.push(...parse(sub.join('\n')));
      else last.text += ` ${sub.map((l) => l.trim()).join(' ')}`;
      continue;
    }
    break;
  }
  return { block: { kind: 'list', ordered, items }, next: i };
}

export function parse(source: string): Block[] {
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  const blocks: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    const trimmed = line.trim();
    if (trimmed === '') { i += 1; continue; }
    if (trimmed.startsWith('```')) {
      const body: string[] = [];
      const language = trimmed.slice(3).trim().split(/\s+/)[0] ?? '';
      i += 1;
      while (i < lines.length && !lines[i]!.trim().startsWith('```')) { body.push(lines[i]!); i += 1; }
      blocks.push({ kind: 'code', text: body.join('\n'), ...(language === '' ? {} : { language }) });
      i += 1;
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(trimmed);
    if (heading !== null) { blocks.push({ kind: 'heading', level: heading[1]!.length, text: heading[2]!.replace(/\s+#+$/, '') }); i += 1; continue; }
    if (/^([-*_])(\s*\1){2,}$/.test(trimmed)) { blocks.push({ kind: 'rule' }); i += 1; continue; }
    if (LIST.test(line)) {
      const { block, next } = readList(lines, i);
      blocks.push(block);
      i = next;
      continue;
    }
    if (trimmed.startsWith('|') && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1] ?? '')) {
      const head = cells(trimmed);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && lines[i]!.trim().startsWith('|')) { rows.push(cells(lines[i]!)); i += 1; }
      blocks.push({ kind: 'table', head, rows });
      continue;
    }
    if (trimmed.startsWith('>')) {
      const body: string[] = [];
      while (i < lines.length && lines[i]!.trim().startsWith('>')) { body.push(lines[i]!.trim().replace(/^>\s?/, '')); i += 1; }
      blocks.push({ kind: 'quote', text: body.join(' ') });
      continue;
    }
    const body: string[] = [];
    while (i < lines.length) {
      const l = lines[i]!;
      const t = l.trim();
      if (t === '' || /^#{1,6}\s/.test(t) || t.startsWith('```') || t.startsWith('>') || LIST.test(l) || (t.startsWith('|') && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1] ?? ''))) break;
      body.push(t);
      i += 1;
    }
    blocks.push({ kind: 'paragraph', text: body.join(' ') });
  }
  return blocks;
}
