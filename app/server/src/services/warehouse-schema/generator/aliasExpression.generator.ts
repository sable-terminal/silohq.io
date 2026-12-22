// The body a person writes for an alias function in the Data Silo (ENG-694; Tommy, 22 December 2026, D-15: alias
// functions only, made by Silo for a person, checked as statements are). The engine makes functions only for its
// administrator, so the person's text never reaches it as text: it is read here into tokens, and written again through
// the SQL builder from them alone (utils/sqlBuilder.util.ts).
//
// What a body may hold, checked on the engine (4.2.0, 22 December 2026): one call of the engine's functions, such as
// round(x * 1.2, 2) or if(x > 1, 'big', 'small'), whose arguments may use the function's parameters, numbers, quoted text,
// operators, comparisons and further calls (the engine refuses anything else at the top, and reading a table anywhere).
// Here: the function's own parameters, function names (never a database's: no dots), numbers, text in single or double
// quotes, and the words of EXPRESSION_WORDS. Nothing else: no comments, no semicolons, no backticks, no names of tables or
// databases, nothing that reads, and none of the engine's AI functions (decision 4, 20 December 2026).

import { AppError } from '../../../utils/errors.util.ts';
import {
  EXPRESSION_WORDS, expressionWord, functionName, ident, numberText, sql, SqlFragment, textConstant, type ExpressionWord,
} from '../../../utils/sqlBuilder.util.ts';

const MAX_CHARACTERS = 2_000;
const OPERATORS = ['<=', '>=', '<>', '!=', '(', ')', ',', '+', '-', '*', '/', '%', '=', '<', '>'] as const;
/** Words that would make the body read or do more than compute a value: named so the refusal can say so. */
const READS = new Set('from select with union insert update delete into table join where values'.split(' '));

const refuse = (message: string): never => {
  throw new AppError('validation', message, { code: 'data_silo.function_body' });
};

/**
 * The body read into tokens and written again through the SQL builder: a fragment that holds nothing the person typed as
 * text. Refused in plain words where it holds what a body may not.
 */
export function aliasBody(text: string, parameters: readonly string[]): SqlFragment {
  if (text.trim().length === 0 || text.length > MAX_CHARACTERS) refuse(`write the function's body: one call of a function, at most ${MAX_CHARACTERS.toLocaleString('en-GB')} characters`);
  const params = new Set(parameters.map((p) => p.toLowerCase()));
  const parts: SqlFragment[] = [];
  let depth = 0;
  // At the top, only one call: its function's name, its opening bracket, and nothing after its closing one.
  let top: 'start' | 'named' | 'open' | 'done' = 'start';
  const ONE_CALL = 'a function\'s body is one call of a function, such as round(x * 1.2, 2) or if(x > 1, \'big\', \'small\'): put the rest inside it';
  const atTop = (kind: 'name' | 'open' | 'other') => {
    if (depth > 0) return;
    if (top === 'start' && kind === 'name') top = 'named';
    else if (top === 'named' && kind === 'open') top = 'open';
    else refuse(ONE_CALL);
  };
  let i = 0;
  const at = (n = 0) => text[i + n] ?? '';
  while (i < text.length) {
    const c = at();
    if (/\s/.test(c)) { i += 1; continue; }
    if (c === ';') refuse('a function\'s body is one expression: take out the semicolon');
    if (c === '`') refuse('a function\'s body names no table or column: take out the backticks');
    if (c === '#' || (c === '-' && at(1) === '-') || (c === '/' && at(1) === '*')) refuse('a function\'s body holds no comments');
    if (c === "'" || c === '"') {
      atTop('other');
      // Text, the quote doubled inside it to hold one.
      let value = '';
      i += 1;
      for (;;) {
        if (i >= text.length) refuse('a piece of text in the body is not closed: end it with its quote');
        if (at() === c && at(1) === c) { value += c; i += 2; continue; }
        if (at() === c) { i += 1; break; }
        value += at();
        i += 1;
      }
      // The engine reads an alias's text twice and drops a backslash on the way (checked on 4.2.0, 22 December 2026).
      if (value.includes('\\')) refuse('text in a function\'s body cannot hold a backslash: the Data Silo would not keep it');
      parts.push(sql`${textConstant(value)}`);
      continue;
    }
    const number = /^\d+(\.\d+)?([eE][+-]?\d+)?/.exec(text.slice(i))?.[0];
    if (number !== undefined) {
      if (at(number.length) === '.' || /[A-Za-z_]/.test(at(number.length))) refuse(`${text.slice(i, i + number.length + 1)} is not a number`);
      atTop('other');
      parts.push(sql`${numberText(number)}`);
      i += number.length;
      continue;
    }
    const word = /^[A-Za-z_][A-Za-z0-9_]*/.exec(text.slice(i))?.[0];
    if (word !== undefined) {
      i += word.length;
      const lower = word.toLowerCase();
      if (text.slice(i).trimStart().startsWith('.')) refuse('a function\'s body names no table or database: use only its parameters and the engine\'s functions');
      if (READS.has(lower)) refuse('a function\'s body is one expression: it reads no table');
      if (text.slice(i).trimStart().startsWith('(') && !params.has(lower)) {
        if (/^(ai_|embed)/.test(lower)) refuse('the Data Silo\'s AI functions are off: Silo calls models itself, where its policy applies');
        atTop('name');
        parts.push(sql`${functionName(lower)}`);
        continue;
      }
      atTop('other');
      if (params.has(lower)) { parts.push(sql`${ident(lower)}`); continue; }
      if ((EXPRESSION_WORDS as readonly string[]).includes(lower)) { parts.push(sql`${expressionWord(lower as ExpressionWord)}`); continue; }
      refuse(`${word} is not one of the function's parameters (${parameters.length === 0 ? 'none' : new Intl.ListFormat('en-GB', { type: 'conjunction' }).format(parameters)}) or a word of an expression`);
    }
    const op = OPERATORS.find((o) => text.startsWith(o, i));
    if (op === undefined) refuse(`${c} cannot be in a function's body`);
    if (op === '(') {
      atTop('open');
      depth += 1;
    } else if (op === ')') {
      depth -= 1;
      if (depth < 0) refuse('a bracket in the body is closed that was never opened');
      if (depth === 0) top = 'done';
    } else {
      atTop('other');
    }
    parts.push(sql`${expressionWord(op!)}`);
    i += op!.length;
  }
  if (depth !== 0) refuse('a bracket in the body is never closed');
  if (top !== 'done') refuse(ONE_CALL);
  return new SqlFragment(parts.map((fragment) => ({ fragment })));
}
