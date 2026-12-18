// C.H.A.O.S stage 10 (D442; CH-80 to 87): a pipeline's updates from links Silo proved, and its owner's limits.
//
// Each update says why Silo offers it, the join before and after, and what its two checks found. The next step is
// marked: check it (Silo runs both versions as you), then approve or decline. Within limits you set, Silo makes such a
// change itself and tells you; every change is a new version, so going back is restoring the one before.

import { useState } from 'react';
import type { Output } from '../../api/client.api.ts';
import { Badge } from '../../components/badge.component.tsx';
import { Banner } from '../../components/banner.component.tsx';
import { Button } from '../../components/button.component.tsx';
import { FormActions, TextField } from '../../components/field.component.tsx';
import { Section } from '../../components/page.component.tsx';
import { QueryView } from '../../components/query.component.tsx';
import { EmptyNote, ErrorMessage } from '../../components/states.component.tsx';
import { Time } from '../../components/time.component.tsx';
import { useToast } from '../../components/toast.component.tsx';
import { useMutation, useQuery } from '../../data/query.data.ts';
import { changeWords, checkLines, limitsWords, linkWords, nextStep, reasonWords, UPDATE_STATUS, type PipelineUpdate } from './pipelineUpdateWords.view.ts';
import styles from './studio.view.module.css';

type Pipeline = Output<'getPipeline'>;
const INVALIDATES = ['listPipelineUpdates', 'getPipeline', 'listPipelineVersions', 'listPipelines'] as const;

/** The Updates tab. onSaved: a version an approval made becomes the editor's pipeline. */
export function PipelineUpdates({ pipeline, edited, onSaved }: { pipeline: Pipeline; edited: boolean; onSaved: (p: Pipeline) => void }) {
  const list = useQuery('listPipelineUpdates', { params: { pipelineId: pipeline.id } });
  return (
    <div className={styles.stack}>
      <Section title="Updates from proven links"
        description="When Silo proves a link between two kinds of record, it looks at this pipeline's joins. A join on fields it has not proven can follow the proven key instead. Each change is checked twice: the link holds, and the pipeline still gives the right result. It is kept as a new version.">
        <QueryView query={list} what="Updates" isEmpty={(d) => d.updates.length === 0}
          empty={<EmptyNote>Nothing to update. Silo looks again each time you open this tab, and tells you when a link it proves could change a join here.</EmptyNote>}>
          {(d) => <div className={styles.stackTight}>{d.updates.map((u) => <UpdateCard key={u.id} pipeline={pipeline} update={u} edited={edited} onSaved={onSaved} />)}</div>}
        </QueryView>
      </Section>
      <LimitsSection pipeline={pipeline} />
    </div>
  );
}

function UpdateCard({ pipeline, update: u, edited, onSaved }: { pipeline: Pipeline; update: PipelineUpdate; edited: boolean; onSaved: (p: Pipeline) => void }) {
  const say = useToast();
  const check = useMutation('checkPipelineUpdate', { invalidates: [...INVALIDATES] });
  const decide = useMutation('decidePipelineUpdate', { invalidates: [...INVALIDATES] });
  const status = UPDATE_STATUS[u.status];
  const next = nextStep(u);
  const archived = pipeline.archivedAt !== null ? 'Archived' : undefined;
  const params = { pipelineId: pipeline.id, updateId: u.id };
  return (
    <div className={styles.card} aria-label={`Update following ${linkWords(u)}`}>
      <div className={styles.cardHead}>
        <strong>Follow {linkWords(u)}</strong>
        <span className={styles.row}><Badge tone={status.tone}>{status.label}</Badge><Time value={u.createdAt} /></span>
      </div>
      <p>{reasonWords(u)}</p>
      <p className={styles.mono}>{changeWords(u)}</p>
      {u.why !== null && u.status !== 'released' && u.status !== 'approved' ? (
        <p>{u.status === 'waiting' ? 'Waiting for you because ' : ''}{u.why}{u.status === 'waiting' ? '.' : ''}</p>
      ) : null}
      {u.checks !== null ? <ul aria-label="What the checks found">{checkLines(u.checks).map((line) => <li key={line}>{line}</li>)}</ul> : null}
      {u.status === 'released' || u.status === 'approved' ? (
        <p>{u.status === 'released' ? 'Silo made it within your limits' : 'You approved it'}: version {u.toVersion}. To go back, restore version {u.fromVersion} in Versions.</p>
      ) : null}
      {check.error !== undefined ? <ErrorMessage error={check.error} /> : null}
      {decide.error !== undefined ? <ErrorMessage error={decide.error} /> : null}
      {next !== null ? (
        <FormActions>
          {next === 'check' ? (
            <Button variant="primary" icon="check" pending={check.pending} blocked={archived ?? check.blocked}
              onClick={() => void check.run({ params }).then((r) => {
                if (!r.ok) return;
                const done = r.data.update.status;
                say(done === 'released' ? 'Checked and made within your limits' : done === 'blocked' ? 'Stopped by its checks' : 'Checked: it waits for you');
              })}>Check it</Button>
          ) : (
            <>
              <Button pending={decide.pending} blocked={archived ?? decide.blocked}
                onClick={() => void decide.run({ params, body: { decision: 'decline' } }).then((r) => { if (r.ok) say('Declined'); })}>Decline</Button>
              <Button variant="primary" icon="check" pending={decide.pending} blocked={archived ?? (edited ? 'Save your changes first' : decide.blocked)}
                onClick={() => void decide.run({ params, body: { decision: 'approve' } }).then((r) => {
                  if (!r.ok) return;
                  onSaved(r.data.pipeline);
                  say(`Approved: version ${r.data.pipeline.version}`);
                })}>Approve</Button>
            </>
          )}
        </FormActions>
      ) : null}
    </div>
  );
}

/** The owner's limits: their standing decision for updates Silo may make on its own, changed or turned off at any time. */
function LimitsSection({ pipeline }: { pipeline: Pipeline }) {
  const say = useToast();
  const save = useMutation('setPipelineUpdateLimits', { invalidates: [...INVALIDATES] });
  const set = pipeline.updateLimits;
  const [rows, setRows] = useState(set === null ? '' : String(set.rowsPercent));
  const [totals, setTotals] = useState(set === null ? '' : String(set.totalsPercent));
  const valid = (v: string) => v.trim() !== '' && Number.isFinite(Number(v)) && Number(v) >= 0 && Number(v) <= 100;
  return (
    <Section title="Updates Silo may make on its own"
      description="Off unless you turn it on. When on, Silo makes an update itself only if the pipeline changes nothing in your systems, reads nothing more, keeps its columns, and its results move no more than you allow here. Anything else waits for you.">
      <Banner tone="info" title={limitsWords(set === null ? null : { rowsPercent: set.rowsPercent, totalsPercent: set.totalsPercent })}>
        {set === null ? 'Every update waits for you to check and approve it.' : <>Set <Time value={set.setAt} />. You are told of each update Silo makes, and can restore the version before it.</>}
      </Banner>
      <form className={styles.fields} onSubmit={(e) => {
        e.preventDefault();
        void save.run({ params: { pipelineId: pipeline.id }, body: { limits: { rowsPercent: Number(rows), totalsPercent: Number(totals) } } })
          .then((r) => { if (r.ok) say('Limits set'); });
      }}>
        <TextField label="Its rows may move by at most (%)" type="number" min={0} max={100} value={rows} onChange={(e) => setRows(e.target.value)}
          error={rows === '' || valid(rows) ? undefined : 'A percentage from 0 to 100'} />
        <TextField label="Each total may move by at most (%)" type="number" min={0} max={100} value={totals} onChange={(e) => setTotals(e.target.value)}
          error={totals === '' || valid(totals) ? undefined : 'A percentage from 0 to 100'} />
        {save.error !== undefined ? <ErrorMessage error={save.error} /> : null}
        <FormActions>
          {set !== null ? (
            <Button pending={save.pending} blocked={save.blocked} onClick={() => void save.run({ params: { pipelineId: pipeline.id }, body: { limits: null } })
              .then((r) => { if (r.ok) { setRows(''); setTotals(''); say('Turned off: every update waits for you'); } })}>Turn off</Button>
          ) : null}
          <Button type="submit" variant="primary" pending={save.pending} blocked={pipeline.archivedAt !== null ? 'Archived' : save.blocked}
            disabled={!valid(rows) || !valid(totals)}>{set === null ? 'Turn on with these limits' : 'Save the limits'}</Button>
        </FormActions>
      </form>
    </Section>
  );
}
