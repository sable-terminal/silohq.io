// Markdown drawn as a document (UI polish, 8 Dec 2026: a skill's procedure showed its "##" and "**" as typed). The
// common forms people and Silo write: headings, paragraphs, lists (nested by indent, numbered or not), tables, quotes,
// rules, fenced code, and inline **strong**, *emphasis*, `code` and [links](https://…). Built as React elements, never
// as HTML from the text, so nothing in it can run; a link opens only an http(s) address, a page in Silo, or mail.
// `copyCode` gives each code block a Copy button (Developer Mode's guides, ENG-731).

import { Fragment, type ReactNode } from 'react';
import { parse, type Block } from '../utils/markdown.util.ts';
import { CopyButton } from './copy.component.tsx';
import styles from './markdown.component.module.css';

const SAFE_LINK = /^(https?:\/\/|\/|mailto:)/i;

/** Inline forms: `code`, **strong**, *emphasis* and [links](…); the rest as text. */
function inline(text: string, key = 'i'): ReactNode[] {
  const out: ReactNode[] = [];
  const pattern = /(`[^`]+`)|(\*\*[^*]+\*\*|__[^_]+__)|(\*[^*\s][^*]*\*|_[^_\s][^_]*_)|(\[[^\]]+\]\([^)\s]+\))/g;
  let at = 0;
  let n = 0;
  for (const m of text.matchAll(pattern)) {
    if (m.index > at) out.push(text.slice(at, m.index));
    const token = m[0];
    const k = `${key}${n++}`;
    if (m[1] !== undefined) out.push(<code key={k} className={styles.code}>{token.slice(1, -1)}</code>);
    else if (m[2] !== undefined) out.push(<strong key={k}>{inline(token.slice(2, -2), k)}</strong>);
    else if (m[3] !== undefined) out.push(<em key={k}>{inline(token.slice(1, -1), k)}</em>);
    else {
      const [, label, href] = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(token)!;
      out.push(SAFE_LINK.test(href!)
        ? <a key={k} href={href} {...(/^https?:/i.test(href!) ? { target: '_blank', rel: 'noreferrer' } : {})}>{inline(label!, k)}</a>
        : <Fragment key={k}>{label}</Fragment>);
    }
    at = m.index + token.length;
  }
  if (at < text.length) out.push(text.slice(at));
  return out;
}

function Blocks({ blocks, copyCode = false }: { blocks: Block[]; copyCode?: boolean }) {
  return (
    <>
      {blocks.map((b, i) => {
        switch (b.kind) {
          case 'heading': {
            // A document's own title is the page's heading's business: its levels start at the page's third.
            const level = Math.min(6, b.level + 2);
            const H = `h${level}` as 'h3';
            return <H key={i} className={styles[`h${Math.min(b.level, 4)}`]}>{inline(b.text)}</H>;
          }
          case 'paragraph': return <p key={i}>{inline(b.text)}</p>;
          case 'list': {
            const L = b.ordered ? 'ol' : 'ul';
            return <L key={i}>{b.items.map((item, j) => <li key={j}>{inline(item.text)}{item.children.length > 0 ? <Blocks blocks={item.children} copyCode={copyCode} /> : null}</li>)}</L>;
          }
          case 'table': return (
            <div key={i} className={styles.tableWrap}>
              <table className={styles.table}>
                <thead><tr>{b.head.map((h, j) => <th key={j} scope="col">{inline(h)}</th>)}</tr></thead>
                <tbody>{b.rows.map((r, j) => <tr key={j}>{r.map((c, k) => <td key={k}>{inline(c)}</td>)}</tr>)}</tbody>
              </table>
            </div>
          );
          case 'quote': return <blockquote key={i}>{inline(b.text)}</blockquote>;
          case 'code': return copyCode ? (
            <div key={i} className={styles.codeBox}>
              <pre className={styles.pre} aria-label={b.language === undefined ? undefined : `${b.language} code`}><code>{b.text}</code></pre>
              <span className={styles.copy}><CopyButton value={b.text} label="Copy code" /></span>
            </div>
          ) : <pre key={i} className={styles.pre}><code>{b.text}</code></pre>;
          case 'rule': return <hr key={i} />;
        }
      })}
    </>
  );
}

export function Markdown({ text, className, copyCode = false }: { text: string; className?: string | undefined; copyCode?: boolean }) {
  return <div className={[styles.markdown, className ?? ''].filter(Boolean).join(' ')}><Blocks blocks={parse(text)} copyCode={copyCode} /></div>;
}
