// Objects that outlive a run of npm run try (tryLocally.script.ts): uploaded files, imported Siloes,
// exports. The store the tests use, held in memory, loaded from a folder as Silo starts and written
// through to it on every change, so a file uploaded yesterday still opens today.
//
// Each object is two files named by its bucket and key: its bytes (.body) and its content type
// (.json), the second written last, so an object half-written when Silo stopped is not loaded.

import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Bucket, ObjectKey } from '../../server/src/infra/objectStorage.infra.ts';
import { createMemoryStore, type MemoryStore } from '../../server/tests/services/memoryStore.helper.ts';

export function createKeptStore(dir: string): MemoryStore {
  const store = createMemoryStore();
  mkdirSync(dir, { recursive: true });
  const file = (entry: string) => path.join(dir, encodeURIComponent(entry));
  for (const name of readdirSync(dir)) {
    if (!name.endsWith('.json')) continue;
    const entry = decodeURIComponent(name.slice(0, -'.json'.length));
    try {
      const { contentType } = JSON.parse(readFileSync(path.join(dir, name), 'utf8')) as { contentType: string };
      store.objects.set(entry, { body: readFileSync(`${file(entry)}.body`), contentType });
    } catch {
      // Unreadable: left out, as a missing object is.
    }
  }
  // The memory store keys an object as bucket:key (memoryStore.helper.ts).
  const sync = (bucket: Bucket, key: ObjectKey) => {
    const entry = `${bucket}:${key}`;
    const found = store.objects.get(entry);
    if (found === undefined) {
      rmSync(`${file(entry)}.json`, { force: true });
      rmSync(`${file(entry)}.body`, { force: true });
      return;
    }
    writeFileSync(`${file(entry)}.body`, found.body);
    writeFileSync(`${file(entry)}.json`, JSON.stringify({ contentType: found.contentType }));
  };
  return {
    ...store,
    async put(bucket, key, body, contentType) { await store.put(bucket, key, body, contentType); sync(bucket, key); },
    async openUpload(bucket, key, contentType) {
      const upload = await store.openUpload(bucket, key, contentType);
      return { ...upload, async finish() { const done = await upload.finish(); sync(bucket, key); return done; } };
    },
    async delete(bucket, key) { await store.delete(bucket, key); sync(bucket, key); },
    async purge(bucket, key) { const purged = await store.purge(bucket, key); sync(bucket, key); return purged; },
  };
}
