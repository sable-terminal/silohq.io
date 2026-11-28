// OCR on the cell (D313): Tesseract (tesseract.js, its engine compiled to WebAssembly) reading
// images of text, with its language data from local files, so nothing is fetched and it runs the
// same on a sovereign or air-gapped cell. English is bundled (@tesseract.js-data/eng, the
// best_int model); other languages are read from FILES_OCR_LANG_PATH where the cell puts them.
//
// One worker, started on first use and stopped after IDLE_MS without work; images are read one at
// a time. An image that takes longer than the timeout stops the worker (Tesseract cannot be
// interrupted otherwise) and fails; the next image starts a new one.

import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import type { Ocr } from '../utils/documentText.util.ts';
import { AppError } from '../utils/errors.util.ts';

const IDLE_MS = 5 * 60_000;

export interface OcrEngine {
  read: Ocr;
  close(): Promise<void>;
}

interface Worker {
  recognize(image: Buffer): Promise<{ data: { text: string; confidence: number } }>;
  terminate(): Promise<unknown>;
}

/** The bundled English model's folder. */
export function bundledLangPath(): string {
  const require = createRequire(import.meta.url);
  return join(dirname(require.resolve('@tesseract.js-data/eng/package.json')), '4.0.0_best_int');
}

export function createOcr(options: { languages?: string; langPath?: string; timeoutMs?: number } = {}): OcrEngine {
  const languages = options.languages ?? 'eng';
  const langPath = options.langPath ?? bundledLangPath();
  const timeoutMs = options.timeoutMs ?? 120_000;
  let worker: Promise<Worker> | undefined;
  let idle: NodeJS.Timeout | undefined;
  let queue: Promise<unknown> = Promise.resolve();

  const stop = async () => {
    const w = worker;
    worker = undefined;
    if (idle !== undefined) clearTimeout(idle);
    idle = undefined;
    if (w !== undefined) await w.then((x) => x.terminate()).catch(() => undefined);
  };
  const start = () => {
    worker ??= (async () => {
      const require = createRequire(import.meta.url);
      const { createWorker } = require('tesseract.js') as { createWorker(langs: string, oem: number, o: Record<string, unknown>): Promise<Worker> };
      return await createWorker(languages, 1, { langPath, cacheMethod: 'none', gzip: true, logger: () => undefined, errorHandler: () => undefined });
    })();
    worker.catch(() => { worker = undefined; });
    return worker;
  };

  const readOne = async (image: Buffer) => {
    if (idle !== undefined) clearTimeout(idle);
    let w: Worker;
    try {
      w = await start();
    } catch (error) {
      throw new AppError('unavailable', 'the OCR did not start', { code: 'ocr.unavailable', cause: error });
    }
    let timer: NodeJS.Timeout | undefined;
    try {
      const out = await Promise.race([
        w.recognize(image),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new AppError('timeout', 'the image took too long to read', { code: 'ocr.timeout' })), timeoutMs); }),
      ]);
      return { text: out.data.text, confidence: Math.max(0, Math.min(100, out.data.confidence)) };
    } catch (error) {
      await stop();
      if (error instanceof AppError) throw error;
      throw new AppError('validation', 'the image could not be read', { code: 'ocr.unreadable', cause: error });
    } finally {
      clearTimeout(timer);
      if (worker !== undefined) {
        idle = setTimeout(() => void stop(), IDLE_MS);
        idle.unref();
      }
    }
  };

  return {
    read(image) {
      const next = queue.then(() => readOne(image));
      queue = next.catch(() => undefined);
      return next;
    },
    async close() {
      await queue;
      await stop();
    },
  };
}
