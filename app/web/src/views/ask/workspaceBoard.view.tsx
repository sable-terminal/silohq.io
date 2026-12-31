'use client';

// Ask's workspace (ENG-860; Tommy, 31 Dec 2026: Ask "should be able to dynamically create workspaces graphs etc depending
// on what the user needs. its UI needs to reflect that"; he chose a conversation beside a live workspace). Beside the
// conversation, what Silo has built in the thread: each answer a tile, as a chart, a table or a summary, with where it was
// read; the newest first and largest. A tile opens to be worked on: the editor Ask already has (D418–D422: versions,
// headings and paragraphs, shown another way, kept as a report, workbook or notebook), here in the workspace, with a way
// back to every tile. A question asked in the conversation says itself there in brief, and its tile appears here.

import { useState } from 'react';
import type { Output } from '../../api/client.api.ts';
import { Button, IconButton } from '../../components/button.component.tsx';
import { Icon } from '../../components/icon.component.tsx';
import { NothingYet } from '../../components/nothingYet.component.tsx';
import { ErrorMessage } from '../../components/states.component.tsx';
import { useMutation, useQuery } from '../../data/query.data.ts';
import { ResultByRef } from '../../results/result.result.tsx';
import { formatDateTime } from '../../utils/format.util.ts';
import { Menu } from '../../components/menu.component.tsx';
import { WorkbookEditor } from '../studio/workbooks.view.tsx';
import { ArtifactPane } from './artifact.view.tsx';
import { ASK_EXPORTS, DOCUMENT_EXPORTS, useAskExport } from './askExport.view.ts';
import { DRAWN, chosenOf, countedOf, shapeOf } from '../../results/structure.result.ts';
import { Expired, readAgainOnce } from './thread.view.tsx';
import styles from './workspaceBoard.view.module.css';

type Turn = Output<'readAskThread'>['turns'][number];

/** The element id a tile is found by, so the conversation can bring it into view. */
export const tileId = (sequence: number): string => `ask-tile-${sequence}`;

/** Brings a tile into view and marks it for a moment, from the conversation's "In the workspace". */
export function showTile(sequence: number): void {
  const tile = document.getElementById(tileId(sequence));
  if (tile === null) return;
  tile.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
  tile.dataset['flash'] = '';
  window.setTimeout(() => delete tile.dataset['flash'], 1600);
}

export function AskWorkspace({ threadId, artifactId, onOpen, onBack }: {
  threadId: string;
  /** What is open to be worked on, in place of the tiles. */
  artifactId: string | undefined;
  onOpen: (artifactId: string) => void;
  onBack: () => void;
}) {
  const thread = useQuery('readAskThread', { params: { threadId } });
  const artifacts = useQuery('listAskArtifacts', { params: { threadId } });
  const [enlarged, setEnlarged] = useState<number | undefined>(undefined);
  // ENG-861: a tile opened as a spreadsheet: the workbook it is kept as, worked on here.
  const [sheet, setSheet] = useState<string | undefined>(undefined);

  if (sheet !== undefined) {
    return (
      <section className={styles.workspace} aria-label="Workspace">
        <div className={styles.back}>
          <Button size="sm" variant="ghost" icon="arrowLeft" onClick={() => setSheet(undefined)}>All of this thread</Button>
        </div>
        <div className={styles.sheet}><WorkbookEditor workbookId={sheet} embedded /></div>
      </section>
    );
  }

  if (artifactId !== undefined) {
    return (
      <section className={styles.workspace} aria-label="Workspace">
        <div className={styles.back}>
          <Button size="sm" variant="ghost" icon="arrowLeft" onClick={onBack}>All of this thread</Button>
        </div>
        <div className={styles.editor}>
          <ArtifactPane key={artifactId} threadId={threadId} artifactId={artifactId} onClose={onBack} />
        </div>
      </section>
    );
  }

  const made = new Map((artifacts.data?.artifacts ?? []).map((a) => [a.madeAtSequence, a.id]));
  // Every answer with a result, newest first: what Silo has built in this thread.
  const tiles = [...(thread.data?.turns ?? [])].filter((t) => t.outcome === 'answer' && t.resultRef !== null).reverse();
  const shown = enlarged === undefined ? tiles : tiles.filter((t) => t.sequence === enlarged);
  return (
    <section className={styles.workspace} aria-label="Workspace">
      <header className={styles.head}>
        <div className={styles.headText}>
          <h2 className={styles.title}><Icon name="sparkle" size={15} />Workspace</h2>
          <span className={styles.count}>{tiles.length === 0 ? 'Empty' : tiles.length === 1 ? '1 item' : `${tiles.length} items`}</span>
        </div>
        {enlarged !== undefined ? <Button size="sm" variant="ghost" icon="arrowLeft" onClick={() => setEnlarged(undefined)}>Every item</Button> : null}
      </header>
      {tiles.length === 0 ? (
        <div className={styles.empty}>
          <NothingYet className={styles.emptyArt} />
          <p className={styles.emptyTitle}>Your workspace</p>
          <p className={styles.emptyText}>Charts, tables and documents Silo builds for you appear here as you ask.</p>
        </div>
      ) : (
        <div className={styles.tiles} data-enlarged={enlarged !== undefined ? '' : undefined}>
          {shown.map((turn, i) => (
            <Tile key={turn.id} threadId={threadId} turn={turn} featured={i === 0} madeId={made.get(turn.sequence)} onOpen={onOpen} onSheet={setSheet}
              enlarged={enlarged === turn.sequence} onEnlarge={() => setEnlarged(enlarged === turn.sequence ? undefined : turn.sequence)} />
          ))}
        </div>
      )}
    </section>
  );
}

/** One thing Silo built: its question as its title, the answer as it is best shown, and what can be done with it. */
function Tile({ threadId, turn, featured, madeId, onOpen, onSheet, enlarged, onEnlarge }: {
  threadId: string; turn: Turn; featured: boolean; madeId: string | undefined; onOpen: (artifactId: string) => void;
  onSheet: (workbookId: string) => void; enlarged: boolean; onEnlarge: () => void;
}) {
  const make = useMutation('makeAskArtifact', { invalidates: ['listAskArtifacts'] });
  const out = useAskExport();
  // What Ask made of this answer, made now if it has not been: what is opened, exported and kept.
  const artifact = async (): Promise<string | undefined> => {
    if (madeId !== undefined) return madeId;
    const r = await make.run({ body: { threadId, sequence: turn.sequence } });
    return r.ok ? r.data.id : undefined;
  };
  const rerun = useMutation('rerunAskTurn', { refresh: false });
  const [resultRef, setResultRef] = useState(turn.resultRef);
  // A picture is offered where the answer has a chart, as its Visual draws it; a table is exported as a document.
  const shown = useQuery('readResult', resultRef === null ? null : { params: { queryId: resultRef } }, { staleMs: 10 * 60_000 });
  const pictured = shown.data !== undefined && (DRAWN.has(chosenOf(shapeOf(shown.data))) || countedOf(shown.data) !== undefined);
  const exports = pictured ? ASK_EXPORTS : DOCUMENT_EXPORTS;
  const [tried, setTried] = useState(false);
  // Expired: read again once, shared with the answer's brief in the conversation, never charged.
  const again = () => void readAgainOnce(turn.id, () => rerun.run({ params: { threadId, sequence: turn.sequence } })).then((ref) => {
    setTried(true);
    if (ref !== null) setResultRef(ref);
  });
  const open = async () => {
    const id = await artifact();
    if (id !== undefined) onOpen(id);
  };
  const sheet = async () => {
    const id = await artifact();
    const workbookId = id === undefined ? undefined : await out.asSheet(id);
    if (workbookId !== undefined) onSheet(workbookId);
  };
  const title = turn.question ?? `Answer ${turn.sequence}`;
  return (
    <article id={tileId(turn.sequence)} className={styles.tile} data-featured={featured ? '' : undefined} aria-label={title}>
      <header className={styles.tileHead}>
        <div className={styles.tileText}>
          <h3 className={styles.tileTitle}>{title}</h3>
          <span className={styles.tileMeta}>{formatDateTime(turn.createdAt)}</span>
        </div>
        <div className={styles.tileActions}>
          <Button size="sm" variant="secondary" icon="edit" pending={make.pending} blocked={make.blocked} onClick={() => void open()}>Open</Button>
          <Button size="sm" variant="ghost" icon="table" pending={out.pending} onClick={() => void sheet()} title="Open it as a spreadsheet to calculate over">Spreadsheet</Button>
          <Menu label="Export" items={exports.map((x) => ({
            label: x.label, icon: x.icon, disabled: out.pending,
            onSelect: () => void artifact().then((id) => (id === undefined ? undefined : out.exportAs(id, x.format, turn.sequence))),
          }))} renderTrigger={(props) => <IconButton {...props} size="sm" icon="download" label="Export" />} />
          <IconButton size="sm" icon={enlarged ? 'close' : 'arrowUpDown'} label={enlarged ? 'Back to every item' : 'Enlarge'} onClick={onEnlarge} />
        </div>
      </header>
      <div className={styles.tileBody}>
        {resultRef === null ? null : (
          <ResultByRef key={resultRef} queryId={resultRef} label={title} question={turn.question ?? undefined}
            expired={() => <Expired pending={rerun.pending} tried={tried || rerun.data !== undefined || rerun.error !== undefined} onRun={again}
              refusal={rerun.data?.refusalReason ?? null} error={rerun.error} />} />
        )}
        {make.error !== undefined ? <ErrorMessage error={make.error} /> : null}
        {out.error !== undefined ? <ErrorMessage error={out.error} /> : null}
      </div>
    </article>
  );
}
