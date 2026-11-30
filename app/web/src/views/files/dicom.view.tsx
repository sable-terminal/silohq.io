'use client';

// A DICOM medical image in a media set (D359), shown, never for diagnosis: a frame drawn by the
// server (monochrome through the file's rescale and a window the person picks; colour as it is),
// the frames stepped through, and every attribute listed with those that identify a person or an
// instance marked. Silo says it is not a diagnostic tool wherever it shows one.

import { useState } from 'react';
import { Badge } from '../../components/badge.component.tsx';
import { Banner } from '../../components/banner.component.tsx';
import { SelectField } from '../../components/field.component.tsx';
import { QueryView } from '../../components/query.component.tsx';
import { DataTable } from '../../components/table.component.tsx';
import { useQuery } from '../../data/query.data.ts';
import { plural } from '../../utils/format.util.ts';
import styles from './files.view.module.css';

/** Windows for a monochrome image: the file's own, then the usual presets (centre/width, in its rescaled units). */
const WINDOWS = [
  { value: 'file', label: 'As the file sets it' }, { value: '40/400', label: 'Soft tissue (40/400)' }, { value: '40/80', label: 'Brain (40/80)' },
  { value: '-600/1500', label: 'Lung (-600/1500)' }, { value: '400/1800', label: 'Bone (400/1800)' },
] as const;

export function DicomViewer({ mediaSetId, itemId, name }: { mediaSetId: string; itemId: string; name: string }) {
  const read = useQuery('getMediaItemDicom', { params: { mediaSetId, itemId } });
  const [frame, setFrame] = useState(0);
  const [window, setWindow] = useState<string>('file');
  const monochrome = read.data?.summary.photometric.startsWith('MONOCHROME') === true;
  const [centre, width] = window === 'file' ? [undefined, undefined] : window.split('/').map(Number);
  const drawn = useQuery('readMediaItemFrame', read.data?.summary.drawable === true
    ? { params: { mediaSetId, itemId, frame }, query: centre === undefined ? {} : { centre, width } } : null);
  return (
    <QueryView query={read} what="The image">
      {(d) => (
        <div className={styles.stack}>
          <Banner tone="warn" title="Not for diagnosis">{d.notice}</Banner>
          {!d.summary.drawable ? <p className={styles.muted}>Not shown: {d.summary.notDrawn}.</p> : drawn.data === undefined ? null : (
            <img src={`data:${drawn.data.contentType};base64,${drawn.data.content}`} alt={`${name}, frame ${frame + 1} of ${d.summary.frames}`} className={styles.full} />
          )}
          <p className={styles.muted}>
            {d.summary.modality || 'Image'} · {d.summary.columns} × {d.summary.rows} · {plural(d.summary.frames, 'frame')}
            {drawn.data?.window != null ? ` · window ${Math.round(drawn.data.window.centre)}/${Math.round(drawn.data.window.width)}` : ''}
          </p>
          {d.summary.frames > 1 ? (
            <label className={styles.row}>
              <span>Frame {frame + 1} of {d.summary.frames}</span>
              <input type="range" min={0} max={d.summary.frames - 1} value={frame} onChange={(e) => setFrame(Number(e.target.value))} aria-label="Frame" />
            </label>
          ) : null}
          {monochrome ? <SelectField label="Window" value={window} onChange={(e) => setWindow(e.target.value)} options={[...WINDOWS]} /> : null}
          {!d.summary.pixelsDeclaredClean ? <p className={styles.muted}>The file does not declare its pixels free of burned-in text: a de-identified copy leaves the pixels as they are.</p> : null}
          <DataTable label="Attributes" rows={d.attributes} rowKey={(a) => `${a.tag}-${a.depth}-${a.value}`} dense columns={[
            { id: 'tag', header: 'Tag', width: 'sm', cell: (a) => <span className={styles.mono}>{a.tag}</span> },
            { id: 'name', header: 'Attribute', primary: true, cell: (a) => `${'· '.repeat(a.depth)}${a.keyword}` },
            { id: 'value', header: 'Value', cell: (a) => a.value },
            { id: 'who', header: <span className="visually-hidden">Identifies</span>, width: 'sm', align: 'end',
              cell: (a) => (a.identifying ? <Badge tone="warn" title="Removed, emptied or replaced in a de-identified copy">Identifies</Badge> : null) },
          ]} />
        </div>
      )}
    </QueryView>
  );
}
