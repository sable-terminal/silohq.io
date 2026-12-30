// ENG-838: where the regression set keeps what it makes (the estate's records and truth, the people's sessions, results and
// pictures): tests/tryData.local/eval/ beside the local Silo's own data, never committed; SILO_EVAL_DIR moves it.
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const DIR = process.env.SILO_EVAL_DIR ?? fileURLToPath(new URL('../tryData.local/eval', import.meta.url));
mkdirSync(DIR, { recursive: true });
