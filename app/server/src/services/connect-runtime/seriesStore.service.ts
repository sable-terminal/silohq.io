// A series Silo's files (D311), read by the cell from the siloes bucket: a file that is not there
// is a series with nothing in that day, month or year, never an error.

import type { ObjectKey, ObjectStore } from '../../infra/objectStorage.infra.ts';
import { AppError } from '../../utils/errors.util.ts';

export interface SeriesStoreChannel {
  /** A file's bytes, or undefined where there is none. */
  read(key: string): Promise<Buffer | undefined>;
}

/** A cell without object storage: a series Silo is unreachable. */
export const NO_SERIES_STORE: SeriesStoreChannel = {
  async read() {
    throw new AppError('unavailable', 'this cell holds no series store', { code: 'connection.series_store_unavailable', retryable: false });
  },
};

export function createSeriesStore(store: ObjectStore): SeriesStoreChannel {
  return {
    async read(key) {
      try {
        return await store.get('siloes', key as ObjectKey);
      } catch (error) {
        if ((error as { code?: unknown }).code === 'storage.not_found') return undefined;
        throw error;
      }
    },
  };
}
