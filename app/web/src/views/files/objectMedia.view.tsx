'use client';

// An object's media (D238): the media set items linked to it that the viewer may see through their
// sets, shown as a set's gallery shows them, and an item linked from a set the viewer may add to.
// A file uploaded here goes into a set the viewer adds to and is linked to this object in the same
// request (D312). The link holds the object's Silo id, known here, never a value of it.

import { useRef, useState } from 'react';
import { useData } from '../../data/query.data.ts';
import { base64Of, ONE_REQUEST, sendSigned } from './transfer.view.ts';
import { Button } from '../../components/button.component.tsx';
import { SelectField } from '../../components/field.component.tsx';
import { ErrorMessage, Loading } from '../../components/states.component.tsx';
import { useToast } from '../../components/toast.component.tsx';
import { useMutation, useQuery } from '../../data/query.data.ts';
import { Thumb, Viewer, type Item } from './media.view.tsx';
import styles from './files.view.module.css';

export function MediaSection({ objectTypeId, objectId, className, titleClassName }: { objectTypeId: string; objectId: string; className?: string | undefined; titleClassName?: string | undefined }) {
  const items = useQuery('listObjectMedia', { query: { objectTypeId, objectId } });
  const [chosen, setChosen] = useState<(Item & { mediaSetName: string }) | undefined>();
  return (
    <section className={className} aria-labelledby="media-title">
      <h2 id="media-title" className={titleClassName}>Media</h2>
      {items.data === undefined ? (items.status === 'error' ? <ErrorMessage error={items.error} onRetry={items.refetch} /> : <Loading label="Reading its media" block={false} />)
        : items.data.items.length === 0 ? <p className={styles.muted}>No media you may see is linked to this object.</p> : (
          <ul className={styles.grid} aria-label="Linked media">
            {items.data.items.map((item) => (
              <li key={item.id}>
                <button type="button" className={styles.tile} aria-pressed={chosen?.id === item.id} onClick={() => setChosen(item)} aria-label={`${item.name}, from ${item.mediaSetName}`}>
                  <Thumb item={item} />
                  <span className={styles.caption}>{item.name}</span>
                  <span className={styles.facts}>{item.mediaSetName}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      {chosen !== undefined ? <Viewer key={chosen.id} item={chosen} mayRemove={false} mayLink={false} onClose={() => setChosen(undefined)} onRemoved={() => undefined} onChanged={() => items.refetch()} /> : null}
      <LinkHere objectTypeId={objectTypeId} objectId={objectId} />
    </section>
  );
}

/** Link an item of a set the viewer owns or adds to. */
function LinkHere({ objectTypeId, objectId }: { objectTypeId: string; objectId: string }) {
  const say = useToast();
  const mine = useQuery('listMediaSets', { query: { filter: 'mine' } });
  const shared = useQuery('listMediaSets', { query: { filter: 'shared' } });
  const [setId, setSetId] = useState('');
  const [itemId, setItemId] = useState('');
  const items = useQuery('listMediaItems', setId === '' ? null : { params: { mediaSetId: setId }, query: { limit: 200 } });
  const link = useMutation('linkMediaItem', { invalidates: ['listObjectMedia', 'listMediaItems'] });
  const sets = [...(mine.data?.mediaSets ?? []), ...(shared.data?.mediaSets ?? [])].filter((s) => s.access !== 'view' && s.archivedAt === null);
  const { api, cache } = useData();
  const file = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<unknown>();
  if (sets.length === 0) return null;
  const upload = async () => {
    const chosen = file.current?.files?.[0];
    if (chosen === undefined || setId === '') return;
    setUploading(true);
    setUploadError(undefined);
    try {
      const linkTo = { objectTypeId, objectId };
      if (chosen.size <= ONE_REQUEST) {
        await api.call('addMediaItem', { params: { mediaSetId: setId }, body: { name: chosen.name, contentBase64: await base64Of(chosen), linkTo } }, { idempotencyKey: crypto.randomUUID() });
      } else {
        const transfer = await api.call('beginMediaUpload', { params: { mediaSetId: setId }, body: { sizeBytes: chosen.size } });
        await sendSigned(transfer, chosen);
        await api.call('completeMediaUpload', { params: { mediaSetId: setId, uploadId: transfer.uploadId }, body: { name: chosen.name, linkTo } }, { idempotencyKey: crypto.randomUUID() });
      }
      cache.invalidateAfter('addMediaItem', ['listObjectMedia', 'listMediaItems', 'getMediaSet']);
      if (file.current !== null) file.current.value = '';
      say(`${chosen.name} added and linked here`);
    } catch (error) {
      setUploadError(error);
    } finally {
      setUploading(false);
    }
  };
  return (
    <form className={styles.rowEnd} aria-label="Link media" onSubmit={async (e) => {
      e.preventDefault();
      const r = await link.run({ params: { mediaSetId: setId, itemId }, body: { objectTypeId, objectId } });
      if (r.ok) {
        setItemId('');
        say('Linked');
      }
    }}>
      <SelectField label="From" value={setId} placeholder="Choose a media set" onChange={(e) => {
        setSetId(e.target.value);
        setItemId('');
      }} options={sets.map((s) => ({ value: s.id, label: s.name }))} />
      <SelectField label="Item" value={itemId} placeholder={items.data === undefined ? 'Choose a set first' : 'Choose an item'} onChange={(e) => setItemId(e.target.value)}
        options={(items.data?.items ?? []).map((i) => ({ value: i.id, label: i.name }))} />
      <Button type="submit" pending={link.pending} blocked={link.blocked} disabled={itemId === ''}>Link it here</Button>
      <label className={styles.stackTight}>
        <span>Or upload one</span>
        <input ref={file} type="file" accept="image/*,video/*,audio/*,application/pdf,.ply,.las,.laz,.e57,.tif,.tiff,.ntf,.nitf" className={styles.fileInput} aria-label="A file to add to the set and link here" />
      </label>
      <Button pending={uploading} disabled={setId === ''} onClick={() => void upload()}>Upload and link here</Button>
      {link.error !== undefined ? <ErrorMessage error={link.error} /> : null}
      {uploadError !== undefined ? <ErrorMessage error={uploadError} /> : null}
    </form>
  );
}
