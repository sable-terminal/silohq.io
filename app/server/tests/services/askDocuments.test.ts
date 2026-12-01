// The documents cited beside an answer (ask/documents.service.ts): none where there are none to
// search, and said as unavailable only when a search failed. The UI walkthrough: with Siloes
// switched off (the default), every answer said "Your documents could not be searched just now".

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createLogger } from '../../src/infra/logger.infra.ts';
import { documentContextFor } from '../../src/services/ask/documents.service.ts';
import { AppError } from '../../src/utils/errors.util.ts';

const logger = createLogger({ service: 'test', cell: 'uk-lon-1', release: 'test', level: 'error', write: () => undefined });
const call = { request: { organisationId: '01a230d9-57ef-78a7-9d32-1fc073071070' }, correlationId: 'c' } as never;
const failing = (error: Error) => ({ documents: { search: async () => { throw error; } }, logger });

test('Siloes switched off: no documents, and nothing said about them', async () => {
  const off = new AppError('forbidden', 'Siloes are switched off for this organisation', { code: 'siloes.disabled' });
  assert.equal(await documentContextFor(failing(off), 'what is in my gmail', call), null);
});

test('a search that fails is said as unavailable', async () => {
  const down = new AppError('unavailable', 'files is not answering', { code: 'service.unreachable' });
  assert.deepEqual(await documentContextFor(failing(down), 'what is in my gmail', call), { status: 'unavailable', results: [] });
});
