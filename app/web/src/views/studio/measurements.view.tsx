'use client';

// Measurement plans (D315): a part's nominal features (planes, holes, cylinders, spheres), the datums
// a scan is aligned by, its tolerances, and the Import Silo its results are written to as rows; or an
// assembly's two part plans, how each sits in it, and its fasteners. A run measures a part's scan
// (a point cloud linked to the part) as you may open it: each feature against its tolerances, or each
// fastener's gap and the shim it needs; a part's scan can be drawn coloured by its deviation.

import { useState } from 'react';
import type { Input, Output } from '../../api/client.api.ts';
import { Badge } from '../../components/badge.component.tsx';
import { Button, IconButton } from '../../components/button.component.tsx';
import { Dialog } from '../../components/dialog.component.tsx';
import { FormActions, SelectField, TextField } from '../../components/field.component.tsx';
import { ObjectPicker, type PickedObject } from '../../components/objectPicker.component.tsx';
import { Page, Section } from '../../components/page.component.tsx';
import { QueryView } from '../../components/query.component.tsx';
import { EmptyNote, EmptyState, ErrorMessage, Loading } from '../../components/states.component.tsx';
import { DataTable } from '../../components/table.component.tsx';
import { Time } from '../../components/time.component.tsx';
import { useToast } from '../../components/toast.component.tsx';
import { useMutation, useQuery } from '../../data/query.data.ts';
import { useVocabulary } from '../../hooks/vocabulary.hook.ts';
import { usePageContext } from '../../shell/context.shell.tsx';
import { formatNumber, plural } from '../../utils/format.util.ts';
import { DeviationView, type DeviationData } from './deviation.view.tsx';
import styles from './studio.view.module.css';
import { Tutorial } from '../tutorial.view.tsx';
import { useAction } from '../../hooks/action.hook.ts';
import { useTypeOptions } from '../../hooks/typeSource.hook.ts';

type Plan = Output<'listMeasurementPlans'>['plans'][number];
type Doc = Input<'createMeasurementPlan'>['body']['document'];
type PartDoc = Extract<Doc, { kind: 'part' }>;
type AssemblyDoc = Extract<Doc, { kind: 'assembly' }>;
type Feature = PartDoc['features'][number];
type Fastener = AssemblyDoc['fasteners'][number];
type V = [number, number, number];
type Run = Output<'runMeasurement'>;

const IDENTITY: [V, V, V] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
type Picked = { object?: PickedObject | undefined; itemId?: string | undefined; mediaSetId?: string | undefined };
const KIND: Record<Feature['kind'], string> = { plane: 'Plane', hole: 'Hole', cylinder: 'Cylinder', sphere: 'Sphere' };
const num = (s: string, fallback = 0) => (s.trim() === '' || Number.isNaN(Number(s)) ? fallback : Number(s));
const opt = (s: string) => (s.trim() === '' || Number.isNaN(Number(s)) ? undefined : Number(s));

/** Three numbers in a row: a position or a direction. */
function VecField({ label, value, onChange }: { label: string; value: V; onChange: (v: V) => void }) {
  return (
    <span className={styles.row}>
      {(['x', 'y', 'z'] as const).map((axis, k) => (
        <TextField key={axis} label={`${label} ${axis}`} type="number" step="any" value={String(value[k])} className={styles.number}
          onChange={(e) => { const next = [...value] as V; next[k] = num(e.target.value); onChange(next); }} />
      ))}
    </span>
  );
}

function OutputFields({ output, onChange }: { output: PartDoc['output'] | undefined; onChange: (o: PartDoc['output']) => void }) {
  const siloes = useQuery('listSiloes', { query: {} });
  const source = useMutation('createSiloSource', { refresh: false });
  const imports = (siloes.data?.siloes ?? []).filter((s) => s.kind === 'import' && s.status === 'active');
  return (
    <div className={styles.fields}>
      <SelectField label="Write results to" value={output?.siloId ?? ''} placeholder={siloes.data === undefined ? 'Listing…' : 'Choose an Import Silo'}
        hint="Each run writes its results there as rows; map them to an object type linked to the part. The Silo must carry every marking the scans carry."
        onChange={async (e) => {
          const r = await source.run({ params: { siloId: e.target.value }, body: { kind: 'upload' } });
          if (r.ok) onChange({ siloId: e.target.value, sourceId: r.data.id, filename: output?.filename ?? 'measurements.csv' });
        }} options={imports.map((s) => ({ value: s.id, label: s.name }))} />
      {output !== undefined ? <TextField label="File name" value={output.filename} onChange={(e) => onChange({ ...output, filename: e.target.value })} /> : null}
      {source.error !== undefined ? <ErrorMessage error={source.error} /> : null}
    </div>
  );
}

const newFeature = (n: number): Feature => ({ key: `feature_${n}`, kind: 'plane', position: [0, 0, 0], direction: [0, 0, 1], extent: 10, window: 0.5 });

function FeatureRow({ f, index, onChange, onRemove }: { f: Feature; index: number; onChange: (f: Feature) => void; onRemove: () => void }) {
  const t = f.tolerances ?? {};
  const tol = (patch: NonNullable<Feature['tolerances']>) => onChange({ ...f, tolerances: { ...t, ...patch } });
  return (
    <fieldset className={styles.fieldset}>
      <legend>Feature {index + 1}</legend>
      <div className={styles.row}>
        <TextField label="Key" value={f.key} onChange={(e) => onChange({ ...f, key: e.target.value })} spellCheck={false} />
        <SelectField label="Kind" value={f.kind} onChange={(e) => onChange({ ...f, kind: e.target.value as Feature['kind'] })}
          options={(Object.keys(KIND) as Feature['kind'][]).map((k) => ({ value: k, label: KIND[k] }))} />
        {f.kind !== 'plane' ? <TextField label="Diameter" type="number" step="any" value={String(f.diameter ?? '')} onChange={(e) => onChange({ ...f, diameter: opt(e.target.value) })} /> : null}
        <IconButton size="sm" icon="trash" label={`Remove feature ${index + 1}`} onClick={onRemove} />
      </div>
      <VecField label={f.kind === 'sphere' ? 'Centre' : f.kind === 'hole' ? 'Centre at the surface' : 'Point'} value={f.position as V} onChange={(position) => onChange({ ...f, position })} />
      {f.kind !== 'sphere' ? <VecField label={f.kind === 'plane' ? 'Outward normal' : 'Axis'} value={f.direction as V} onChange={(direction) => onChange({ ...f, direction })} /> : null}
      <div className={styles.row}>
        <TextField label={f.kind === 'plane' ? 'Radius taken' : f.kind === 'hole' ? 'Depth taken' : f.kind === 'cylinder' ? 'Half length' : 'Extent'} type="number" step="any" value={String(f.extent)}
          onChange={(e) => onChange({ ...f, extent: num(e.target.value, 1) })} />
        <TextField label="Window" type="number" step="any" value={String(f.window)} hint="How far off the surface a point is still taken" onChange={(e) => onChange({ ...f, window: num(e.target.value, 0.5) })} />
      </div>
      <div className={styles.row}>
        <TextField label="Position (zone Ø)" type="number" step="any" value={String(t.position ?? '')} onChange={(e) => tol({ position: opt(e.target.value) })} />
        {f.kind !== 'plane' ? <>
          <TextField label="Size minus" type="number" step="any" value={String(t.size?.minus ?? '')} onChange={(e) => tol({ size: opt(e.target.value) === undefined && t.size?.plus === undefined ? undefined : { minus: num(e.target.value), plus: t.size?.plus ?? 0 } })} />
          <TextField label="Size plus" type="number" step="any" value={String(t.size?.plus ?? '')} onChange={(e) => tol({ size: opt(e.target.value) === undefined && t.size?.minus === undefined ? undefined : { minus: t.size?.minus ?? 0, plus: num(e.target.value) } })} />
        </> : null}
        <TextField label="Form" type="number" step="any" value={String(t.form ?? '')} onChange={(e) => tol({ form: opt(e.target.value) })} />
        {f.kind !== 'sphere' ? <TextField label="Orientation (°)" type="number" step="any" value={String(t.orientation ?? '')} onChange={(e) => tol({ orientation: opt(e.target.value) })} /> : null}
      </div>
    </fieldset>
  );
}

function PlanDialog({ plan, onClose }: { plan: Plan | undefined; onClose: () => void }) {
  const say = useToast();
  const vocabulary = useVocabulary();
  const typeOptions = useTypeOptions(vocabulary.data);
  const plans = useQuery('listMeasurementPlans', { query: {} });
  const create = useMutation('createMeasurementPlan', { invalidates: ['listMeasurementPlans'] });
  const save = useMutation('saveMeasurementPlan', { invalidates: ['listMeasurementPlans', 'getMeasurementPlan'] });
  const [name, setName] = useState(plan?.name ?? '');
  const [typeId, setTypeId] = useState(plan?.objectTypeId ?? '');
  const [kind, setKind] = useState<Doc['kind']>(plan?.kind ?? 'part');
  const [part, setPart] = useState<Omit<PartDoc, 'output'>>(plan?.document.kind === 'part' ? plan.document : { kind: 'part', features: [newFeature(1)], datums: ['feature_1', 'feature_1'] });
  const [assembly, setAssembly] = useState<Omit<AssemblyDoc, 'output'>>(plan?.document.kind === 'assembly' ? plan.document : {
    kind: 'assembly', parts: [{ planId: '', placement: { rotation: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], translation: [0, 0, 0] } }, { planId: '', placement: { rotation: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], translation: [0, 0, 0] } }],
    fasteners: [{ key: 'fastener_1', position: [0, 0, 0], axis: [0, 0, 1] }], radius: 6, depth: 2, nominalGap: 0, shimStep: 0.1,
  });
  const [output, setOutput] = useState<PartDoc['output'] | undefined>(plan?.document.output);
  const keys = part.features.map((f) => f.key);
  const partPlans = (plans.data?.plans ?? []).filter((p) => p.kind === 'part' && p.id !== plan?.id);
  const busy = create.pending || save.pending;
  const error = create.error ?? save.error;
  const ready = name.trim() !== '' && typeId !== '' && output !== undefined;
  const setDatum = (k: number, key: string) => {
    const d = [...(part.datums ?? [])];
    d[k] = key;
    setPart({ ...part, datums: d.filter((x, i) => i < 2 || x !== '') });
  };
  return (
    <Dialog open onClose={onClose} title={plan === undefined ? 'New measurement plan' : `Edit ${plan.name}`} size="lg" busy={busy}
      description="The design's geometry and tolerances, the datums a scan is aligned by, and where its results go. Units are the part's (millimetres, usually).">
      <form className={styles.form} onSubmit={async (e) => {
        e.preventDefault();
        const document = (kind === 'part' ? { ...part, output } : { ...assembly, output }) as Doc;
        const r = plan === undefined
          ? await create.run({ body: { name: name.trim(), objectTypeId: typeId, document } })
          : await save.run({ params: { planId: plan.id }, body: { name: name.trim(), objectTypeId: typeId, document, lockVersion: plan.lockVersion } });
        if (r.ok) {
          say(plan === undefined ? 'Measurement plan made' : 'Measurement plan saved');
          onClose();
        }
      }}>
        <div className={styles.fields}>
          <TextField label="Name" required value={name} onChange={(e) => setName(e.target.value)} />
          <SelectField label={kind === 'part' ? 'The part\'s type' : 'The assembly\'s type'} required value={typeId} placeholder="Choose a type" onChange={(e) => setTypeId(e.target.value)}
            options={typeOptions(true)} />
          {plan === undefined ? <SelectField label="It measures" value={kind} onChange={(e) => setKind(e.target.value as Doc['kind'])}
            options={[{ value: 'part', label: 'A part: its features' }, { value: 'assembly', label: 'An assembly: two parts at their fasteners' }]} /> : null}
        </div>
        {kind === 'part' ? (
          <>
            <Section title="Features" description="Points are taken for each near its nominal surface: within its window, within its extent.">
              {part.features.map((f, i) => (
                <FeatureRow key={i} f={f} index={i} onChange={(next) => setPart({ ...part, features: part.features.map((x, j) => (j === i ? next : x)) })}
                  onRemove={() => setPart({ ...part, features: part.features.filter((_, j) => j !== i) })} />
              ))}
              <Button size="sm" icon="plus" onClick={() => setPart({ ...part, features: [...part.features, newFeature(part.features.length + 1)] })}>Add a feature</Button>
            </Section>
            <Section title="Aligned by" description="Datums: the primary (a plane, hole or cylinder), the secondary and, where needed, the tertiary. The scan must start within their windows.">
              <div className={styles.row}>
                {(['Primary', 'Secondary', 'Tertiary'] as const).map((label, k) => (
                  <SelectField key={label} label={label} value={part.datums?.[k] ?? ''} placeholder={k === 2 ? 'None' : 'Choose'} onChange={(e) => setDatum(k, e.target.value)}
                    options={[...(k === 2 ? [{ value: '', label: 'None' }] : []), ...keys.map((key) => ({ value: key, label: key }))]} />
                ))}
              </div>
            </Section>
          </>
        ) : (
          <>
            <Section title="Its parts" description="Each part is aligned by its own plan, then placed in the assembly: a rotation (rows) and a translation.">
              {assembly.parts.map((p, k) => (
                <fieldset key={k} className={styles.fieldset}>
                  <legend>Part {k + 1}</legend>
                  <SelectField label="Part plan" required value={p.planId} placeholder="Choose a part plan" onChange={(e) => setAssembly({ ...assembly, parts: assembly.parts.map((x, j) => (j === k ? { ...x, planId: e.target.value } : x)) as AssemblyDoc['parts'] })}
                    options={partPlans.map((x) => ({ value: x.id, label: x.name }))} />
                  <VecField label="Translation" value={p.placement.translation as V} onChange={(translation) => setAssembly({ ...assembly, parts: assembly.parts.map((x, j) => (j === k ? { ...x, placement: { ...x.placement, translation } } : x)) as AssemblyDoc['parts'] })} />
                  {[0, 1, 2].map((row) => (
                    <VecField key={row} label={`Rotation row ${row + 1}`} value={(p.placement.rotation ?? IDENTITY)[row] as V} onChange={(v) => setAssembly({
                      ...assembly, parts: assembly.parts.map((x, j) => (j === k ? { ...x, placement: { ...x.placement, rotation: (x.placement.rotation ?? IDENTITY).map((r, i) => (i === row ? v : r)) as AssemblyDoc['parts'][0]['placement']['rotation'] } } : x)) as AssemblyDoc['parts'],
                    })} />
                  ))}
                </fieldset>
              ))}
            </Section>
            <Section title="Fasteners" description="Where each axis crosses the interface, and its direction from the first part towards the second.">
              {assembly.fasteners.map((ft: Fastener, i) => (
                <fieldset key={i} className={styles.fieldset}>
                  <legend>Fastener {i + 1}</legend>
                  <div className={styles.row}>
                    <TextField label="Key" value={ft.key} onChange={(e) => setAssembly({ ...assembly, fasteners: assembly.fasteners.map((x, j) => (j === i ? { ...x, key: e.target.value } : x)) })} spellCheck={false} />
                    <IconButton size="sm" icon="trash" label={`Remove fastener ${i + 1}`} disabled={assembly.fasteners.length === 1} onClick={() => setAssembly({ ...assembly, fasteners: assembly.fasteners.filter((_, j) => j !== i) })} />
                  </div>
                  <VecField label="At" value={ft.position as V} onChange={(position) => setAssembly({ ...assembly, fasteners: assembly.fasteners.map((x, j) => (j === i ? { ...x, position } : x)) })} />
                  <VecField label="Axis" value={ft.axis as V} onChange={(axis) => setAssembly({ ...assembly, fasteners: assembly.fasteners.map((x, j) => (j === i ? { ...x, axis } : x)) })} />
                </fieldset>
              ))}
              <Button size="sm" icon="plus" onClick={() => setAssembly({ ...assembly, fasteners: [...assembly.fasteners, { key: `fastener_${assembly.fasteners.length + 1}`, position: [0, 0, 0], axis: [0, 0, 1] }] })}>Add a fastener</Button>
              <div className={styles.row}>
                <TextField label="Face radius" type="number" step="any" value={String(assembly.radius)} onChange={(e) => setAssembly({ ...assembly, radius: num(e.target.value, 6) })} />
                <TextField label="Face depth" type="number" step="any" value={String(assembly.depth)} onChange={(e) => setAssembly({ ...assembly, depth: num(e.target.value, 2) })} />
                <TextField label="Nominal gap" type="number" step="any" value={String(assembly.nominalGap)} onChange={(e) => setAssembly({ ...assembly, nominalGap: num(e.target.value) })} />
                <TextField label="Shim step" type="number" step="any" value={String(assembly.shimStep)} onChange={(e) => setAssembly({ ...assembly, shimStep: num(e.target.value, 0.1) })} />
              </div>
            </Section>
          </>
        )}
        <Section title="Results"><OutputFields output={output} onChange={setOutput} /></Section>
        {error !== undefined ? <ErrorMessage error={error} /> : null}
        <FormActions>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" pending={busy} disabled={!ready}>{plan === undefined ? 'Make it' : 'Save'}</Button>
        </FormActions>
      </form>
    </Dialog>
  );
}

/** A part's scans: point clouds linked to it that you may open. */
function ScanPicker({ label, typeId, value, onChange }: { label: string; typeId: string; value: Picked; onChange: (v: Picked) => void }) {
  const media = useQuery('listObjectMedia', value.object === undefined ? null : { query: { objectTypeId: typeId, objectId: value.object.objectId, limit: 60 } });
  const scans = (media.data?.items ?? []).filter((i) => i.kind === 'point_cloud' && i.canOpen);
  return (
    <div className={styles.stackTight}>
      <ObjectPicker label={label} objectTypeIds={[typeId]} value={value.object} onChange={(object) => onChange(object === undefined ? {} : { object })} />
      {value.object !== undefined ? (
        <SelectField label="Its scan" value={value.itemId ?? ''} placeholder={media.data === undefined ? 'Listing…' : scans.length === 0 ? 'No scan is linked to it' : 'Choose a scan'}
          onChange={(e) => { const s = scans.find((x) => x.id === e.target.value); onChange({ ...value, itemId: s?.id, mediaSetId: s?.mediaSetId }); }}
          options={scans.map((s) => ({ value: s.id, label: `${s.name}${s.points !== null ? `, ${formatNumber(s.points)} points` : ''}` }))} />
      ) : null}
    </div>
  );
}

function Results({ run }: { run: Run }) {
  if (run.status === 'failed') return <ErrorMessage error={new Error(run.failure ?? 'The run failed')} />;
  return (
    <div className={styles.stack} data-grow-host="">
      <p className={styles.muted}>
        {run.alignment !== undefined ? (run.alignment.by === 'datums' ? `Aligned by its datums in ${plural(run.alignment.passes ?? 0, 'pass')}. ` : `Aligned by a best fit, ${formatNumber(run.alignment.residual ?? 0, 4)} off on average. `) : ''}
        {plural(run.measured ?? 0, run.gaps !== undefined ? 'fastener' : 'feature')} measured, {run.passed ?? 0} within tolerance, {run.failedChecks ?? 0} out{run.notMeasured ? `, ${run.notMeasured} with too few points` : ''}. Written to the plan&apos;s Silo.
      </p>
      {run.results !== undefined ? (
        <DataTable label="Features" dense rows={run.results} rowKey={(r) => r.key} columns={[
          { id: 'k', header: 'Feature', primary: true, cell: (r) => <span className={styles.mono}>{r.key}</span> },
          { id: 'kind', header: 'Kind', width: 'sm', cell: (r) => KIND[r.kind] },
          { id: 'tp', header: 'True position', width: 'sm', align: 'end', cell: (r) => (r.truePosition === null ? '—' : formatNumber(r.truePosition, 4)) },
          { id: 'size', header: 'Size', width: 'sm', align: 'end', cell: (r) => (r.size === null ? '—' : formatNumber(r.size, 4)) },
          { id: 'form', header: 'Form', width: 'sm', align: 'end', cell: (r) => (r.form === null ? '—' : formatNumber(r.form, 4)) },
          { id: 'or', header: 'Angle', width: 'sm', align: 'end', cell: (r) => (r.orientation === null ? '—' : `${formatNumber(r.orientation, 3)}°`) },
          { id: 'ok', header: 'Result', width: 'md', cell: (r) => (r.status !== 'measured' ? <Badge tone="warn">Too few points</Badge>
            : r.ok === null ? <span className={styles.muted}>No tolerance</span>
              : <span className={r.ok ? styles.ok : styles.bad}>{r.ok ? 'Within tolerance' : `Out: ${r.checks.filter((c) => !c.ok).map((c) => c.tolerance).join(', ')}`}</span>) },
        ]} />
      ) : null}
      {run.gaps !== undefined ? (
        <DataTable label="Fasteners" dense rows={run.gaps} rowKey={(g) => g.key} columns={[
          { id: 'k', header: 'Fastener', primary: true, cell: (g) => <span className={styles.mono}>{g.key}</span> },
          { id: 'gap', header: 'Gap', width: 'sm', align: 'end', cell: (g) => (g.gap === null ? '—' : formatNumber(g.gap, 3)) },
          { id: 'shim', header: 'Shim', width: 'sm', align: 'end', cell: (g) => (g.status !== 'measured' ? <Badge tone="warn">Too few points</Badge> : g.shim === 0 ? 'None' : formatNumber(g.shim ?? 0, 3)) },
        ]} />
      ) : null}
    </div>
  );
}

function RunDialog({ plan, onClose }: { plan: Plan; onClose: () => void }) {
  const run = useMutation('runMeasurement', { invalidates: ['listMeasurementRuns'] });
  const view = useMutation('readMeasurementView', { refresh: false });
  const plans = useQuery('listMeasurementPlans', { query: {} });
  const [scans, setScans] = useState<[Picked, Picked]>([{}, {}]);
  const [drawn, setDrawn] = useState<DeviationData | undefined>();
  const typeOf = (k: number) => (plan.document.kind === 'part' ? plan.objectTypeId : plans.data?.plans.find((p) => p.id === (plan.document as AssemblyDoc).parts[k]!.planId)?.objectTypeId ?? plan.objectTypeId);
  const scanOf = (k: number) => ({ objectId: scans[k]!.object!.objectId, mediaSetId: scans[k]!.mediaSetId!, itemId: scans[k]!.itemId! });
  const count = plan.document.kind === 'part' ? 1 : 2;
  const ready = scans.slice(0, count).every((s) => s.itemId !== undefined);
  return (
    <Dialog open onClose={onClose} title={`Measure with ${plan.name}`} size="lg" busy={run.pending}>
      <div className={styles.stack} data-grow-host="">
        {Array.from({ length: count }, (_, k) => (
          <ScanPicker key={k} label={count === 1 ? 'The part' : `Part ${k + 1}`} typeId={typeOf(k)} value={scans[k]!}
            onChange={(v) => setScans((s) => (k === 0 ? [v, s[1]] : [s[0], v]))} />
        ))}
        <span className={styles.row}>
          <Button variant="primary" pending={run.pending} blocked={run.blocked} disabled={!ready}
            onClick={() => void run.run({ params: { planId: plan.id }, body: count === 1 ? { scan: scanOf(0) } : { scans: [scanOf(0), scanOf(1)] } })}>Measure</Button>
          {plan.document.kind === 'part' ? <Button pending={view.pending} disabled={!ready} onClick={() => void view.run({ params: { planId: plan.id }, body: { scan: scanOf(0) } }).then((r) => {
            if (!r.ok) return;
            const f32 = (b64: string) => { const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)); return new Float32Array(bytes.buffer); };
            setDrawn({ positions: f32(r.data.positions), deviations: f32(r.data.deviations), scale: r.data.scale });
          })}>Show its deviations</Button> : null}
        </span>
        {run.pending ? <Loading label="Reading, aligning and measuring the scan" block={false} /> : null}
        {run.error !== undefined ? <ErrorMessage error={run.error} /> : null}
        {view.error !== undefined ? <ErrorMessage error={view.error} /> : null}
        {run.data !== undefined ? <Results run={run.data} /> : null}
        {drawn !== undefined ? <DeviationView data={drawn} label={`The scan coloured by its deviation from ${plan.name}`} /> : null}
      </div>
    </Dialog>
  );
}

function Runs({ plan }: { plan: Plan }) {
  const runs = useQuery('listMeasurementRuns', { params: { planId: plan.id } });
  return (
    <QueryView query={runs} what="Its runs" isEmpty={(d) => d.runs.length === 0} empty={<EmptyNote>Not run yet.</EmptyNote>}>
      {(d) => (
        <DataTable label={`Runs of ${plan.name}`} dense rows={d.runs.slice(0, 20)} rowKey={(r) => r.id} columns={[
          { id: 'at', header: 'Run', primary: true, cell: (r) => <Time value={r.startedAt} /> },
          { id: 's', header: 'State', width: 'sm', cell: (r) => (r.status === 'failed' ? <span className={styles.bad} title={r.failure ?? undefined}>Failed</span> : r.status === 'running' ? 'Running' : 'Written') },
          { id: 'm', header: 'Measured', width: 'sm', align: 'end', cell: (r) => (r.measured ?? '—') },
          { id: 'p', header: 'Within', width: 'sm', align: 'end', cell: (r) => (r.passed ?? '—') },
          { id: 'f', header: 'Out', width: 'sm', align: 'end', cell: (r) => (r.failedChecks ?? '—') },
          { id: 'v', header: 'Version', width: 'sm', align: 'end', cell: (r) => String(r.planVersion) },
        ]} />
      )}
    </QueryView>
  );
}

/** /studio/measurements/: measurement plans, their runs, and measuring with them. */
export function Measurements() {
  const { lookup } = useVocabulary();
  const plans = useQuery('listMeasurementPlans', { query: {} });
  const archive = useAction('archiveMeasurementPlan', { failures: 'toast', said: 'Measurement plan archived',  invalidates: ['listMeasurementPlans'] });
  const [editing, setEditing] = useState<Plan | 'new' | undefined>();
  const [running, setRunning] = useState<Plan | undefined>();
  const [open, setOpen] = useState<string | undefined>();
  usePageContext({ scope: { kind: 'page', page: 'studio' }, scopeLabel: 'Measurements' });
  return (
    <Page title="Measurements" crumbs={[{ label: 'Apps and tools' }]}
      description="Scans of parts measured against their design: each feature against its tolerances, or mating parts' gaps and shims at each fastener. Results are written to an Import Silo as rows."
      actions={<Button variant="primary" icon="plus" onClick={() => setEditing('new')}>New measurement plan</Button>}>
      <QueryView query={plans} what="Measurement plans" isEmpty={(d) => d.plans.length === 0}
        empty={<Tutorial of="studio.measurements" icon="cube" title="No measurement plan yet" action={<Button size="sm" variant="primary" icon="plus" onClick={() => setEditing('new')}>New measurement plan</Button>}>Describe a part&apos;s features, datums and tolerances; link its scans (point clouds in a media set) to the part; then measure.</Tutorial>}>
        {(d) => (
          <div className={styles.stack} data-grow-host="">
            <DataTable label="Measurement plans" rows={d.plans} rowKey={(p) => p.id} columns={[
              { id: 'name', header: 'Plan', primary: true, cell: (p) => <span className={styles.stackTight}>{p.name}<span className={styles.muted}>{p.kind === 'part' ? 'A part' : 'An assembly'} of {lookup?.typeName(p.objectTypeId, true) ?? 'a type'}</span></span> },
              { id: 'n', header: 'Measures', width: 'md', cell: (p) => (p.document.kind === 'part' ? plural(p.document.features.length, 'feature') : plural(p.document.fasteners.length, 'fastener')) },
              { id: 'v', header: 'Version', width: 'sm', align: 'end', cell: (p) => String(p.lockVersion) },
              { id: 'act', header: <span className="visually-hidden">Act</span>, width: 'lg', align: 'end', cell: (p) => (
                <span className={styles.row}>
                  <Button size="sm" variant="primary" onClick={() => setRunning(p)}>Measure</Button>
                  <Button size="sm" variant="ghost" onClick={() => setOpen(open === p.id ? undefined : p.id)}>{open === p.id ? 'Hide runs' : 'Runs'}</Button>
                  <Button size="sm" variant="ghost" onClick={() => setEditing(p)}>Edit</Button>
                  <Button size="sm" variant="ghost" blocked={archive.blocked} onClick={() => void archive.run({ params: { planId: p.id } })}>Archive</Button>
                </span>
              ) },
            ]} />
            {open !== undefined && d.plans.some((p) => p.id === open) ? <Section title={`Runs of ${d.plans.find((p) => p.id === open)!.name}`}><Runs plan={d.plans.find((p) => p.id === open)!} /></Section> : null}
          </div>
        )}
      </QueryView>
      {editing !== undefined ? <PlanDialog key={editing === 'new' ? 'new' : editing.id} plan={editing === 'new' ? undefined : editing} onClose={() => setEditing(undefined)} /> : null}
      {running !== undefined ? <RunDialog plan={running} onClose={() => setRunning(undefined)} /> : null}
    </Page>
  );
}
