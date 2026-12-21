// A person's SQL, read only for where its statements end (ENG-687). The Data Silo's engine runs every statement it is
// sent in one request, even when the client asked for one (checked on 4.2.0, 21 December 2026: "set …; select …"
// ran both), so a second statement could change the session's limits before the first is read. Silo sends a
// person's text only when it holds exactly one statement.
//
// The engine's reading, which this follows (checked on 4.2.0, 21 December 2026): '…' and "…" strings take a backslash
// escape and a doubled quote; `…` names take a doubled backtick; -- (with or without a space) runs to the end of the
// line, /* … */ to its end; # is not a comment. A semicolon inside a comment is refused as well, so a difference in
// how a comment is read can never hide a second statement. Nothing is rewritten.

export interface ScriptReading {
  /** Each statement's own text, trimmed; whitespace and comments alone are left out. */
  statements: string[];
  /** A semicolon inside a comment. */
  semicolonInComment: boolean;
}

export function readScript(script: string): ScriptReading {
  const statements: string[] = [];
  let semicolonInComment = false;
  let start = 0;
  let i = 0;
  let meaningful = false;
  const push = (end: number) => {
    const text = script.slice(start, end).trim();
    if (meaningful && text !== '') statements.push(text);
    meaningful = false;
  };
  while (i < script.length) {
    const c = script[i]!;
    const next = script[i + 1];
    if (c === '-' && next === '-') {
      const end = script.indexOf('\n', i);
      const stop = end < 0 ? script.length : end + 1;
      if (script.slice(i, stop).includes(';')) semicolonInComment = true;
      i = stop;
      continue;
    }
    if (c === '/' && next === '*') {
      const end = script.indexOf('*/', i + 2);
      const stop = end < 0 ? script.length : end + 2;
      if (script.slice(i, stop).includes(';')) semicolonInComment = true;
      // An optimiser hint (/*+ … */) is part of the statement.
      if (script[i + 2] === '+') meaningful = true;
      i = stop;
      continue;
    }
    if (c === '\'' || c === '"' || c === '`') {
      meaningful = true;
      i += 1;
      while (i < script.length) {
        if (script[i] === '\\' && c !== '`') { i += 2; continue; }
        if (script[i] === c) {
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
  return { statements, semicolonInComment };
}

/** A hint that sets the session for one statement: it would lift the row cap and time limit Silo sets. */
export const SESSION_HINT = /\bset_var\s*\(/i;
