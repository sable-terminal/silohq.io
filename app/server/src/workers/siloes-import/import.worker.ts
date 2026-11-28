// siloes-import's background work: processing received files, polling watched locations,
// reading stored documents' text (D313), tiling rasters (D316), and metering Import files at each window.

import type { Worker } from '../../infra/service.infra.ts';
import { meterImportFiles, pollWatched, processReceived } from '../../services/siloes-import/process.service.ts';
import { readDueTexts, type TextDeps } from '../../services/siloes-import/fileText.service.ts';
import { readDueRasters } from '../../services/siloes-import/fileRaster.service.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import { sleep } from '../../utils/time.util.ts';

function every(name: string, seconds: number, work: () => Promise<unknown>, onError: (error: unknown) => void): Worker {
  return {
    name,
    async run(signal) {
      while (!signal.aborted) {
        await sleep(seconds * 1_000, signal).catch(() => undefined);
        if (signal.aborted) break;
        await work().catch(onError);
      }
    },
  };
}

export function importWorkers(deps: TextDeps, timing: { processSeconds: number; meteringSeconds: number; pricePerGibMonth: string; textSeconds?: number }): Worker[] {
  const failed = (event: string) => (error: unknown) => deps.logger.failure('an Import pass failed', error, { event });
  return [
    every('import-process', timing.processSeconds, () => processReceived(deps, uuidv7()), failed('import.process_failed')),
    every('import-watch', timing.processSeconds, () => pollWatched(deps, uuidv7()), failed('import.watch_failed')),
    every('import-text', timing.textSeconds ?? timing.processSeconds, () => readDueTexts(deps, uuidv7()), failed('import.text_pass_failed')),
    // D316: rasters drawn into map tiles.
    every('import-raster', timing.textSeconds ?? timing.processSeconds, () => readDueRasters(deps, uuidv7()), failed('import.raster_pass_failed')),
    every('import-metering', timing.meteringSeconds, () => meterImportFiles({ ...deps, intervalSeconds: timing.meteringSeconds,
      pricePerGibMonth: timing.pricePerGibMonth }, uuidv7()), failed('import.metering_failed')),
  ];
}
