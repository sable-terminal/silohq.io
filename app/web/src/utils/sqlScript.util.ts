// A SQL script split into its statements (ENG-687): the Data Silo runs one statement at a time, so the page sends a
// script's statements in order. A semicolon ends a statement only outside quotes ('', "", ``) and comments (-- to the
// end of the line, /* to */). Statements that are only whitespace or comments are left out. Nothing is rewritten:
// each statement is its own text, as written.

export function splitStatements(script: string): string[] {
  const out: string[] = [];
  let start = 0;
  let i = 0;
  let meaningful = false;
  const push = (end: number) => {
    const text = script.slice(start, end).trim();
    if (meaningful && text !== '') out.push(text);
    meaningful = false;
  };
  while (i < script.length) {
    const c = script[i]!;
    const next = script[i + 1];
    if (c === '-' && next === '-') {
      const end = script.indexOf('\n', i);
      i = end < 0 ? script.length : end + 1;
      continue;
    }
    if (c === '/' && next === '*') {
      const end = script.indexOf('*/', i + 2);
      i = end < 0 ? script.length : end + 2;
      continue;
    }
    if (c === '\'' || c === '"' || c === '`') {
      meaningful = true;
      i += 1;
      while (i < script.length) {
        if (script[i] === '\\' && c !== '`') { i += 2; continue; }
        if (script[i] === c) {
          // A doubled quote is the quote itself.
          if (script[i + 1] === c) { i += 2; continue; }
          break;
        }
        i += 1;
      }
      i += 1;
      continue;
    }
    if (c === ';') {
      push(i);
      start = i + 1;
      i += 1;
      continue;
    }
    if (!/\s/.test(c)) meaningful = true;
    i += 1;
  }
  push(script.length);
  return out;
}
