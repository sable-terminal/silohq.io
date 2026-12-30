// Which system decides where systems disagree (ENG-831, spec 23.4): recognition reads a type's objects as the person
// asking and works out, for each property its systems disagree on, which system's value to use and why; resolution keeps
// each as a proposal someone else approves (proposal.contract.ts, field_authority).

import { z } from 'zod';
import { defineContract } from '../endpoint.contract.ts';
import { fieldAuthoritySuggestions } from '../resolution/proposal.contract.ts';

export const suggestFieldAuthorities = defineContract({
  service: 'recognition', name: 'suggestFieldAuthorities', method: 'POST', path: '/v1/recognition/authority-suggestions',
  callers: ['gateway', 'fde-orchestrator'],
  context: 'organisation', idempotency: 'none',
  body: z.strictObject({ objectTypeId: z.uuid() }),
  response: fieldAuthoritySuggestions.extend({
    /** Objects read, and how many of them more than one system holds. */
    objects: z.int().min(0),
    shared: z.int().min(0),
  }),
});
