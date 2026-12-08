// A consultation service with nothing set up (no scheduling provider, no email): for tests of other parts of the server.

import { openDatabase } from '../../src/infra/sqlite.infra.ts';
import { createConsultationRepo } from '../../src/repos/consultation.repo.ts';
import { createConsultationService } from '../../src/services/consultations/consultation.service.ts';

export const closedConsultations = () => createConsultationService({
  repo: createConsultationRepo(openDatabase(':memory:')), scheduler: undefined, mailer: undefined, notifyTo: undefined,
  webhookSecret: undefined, rules: { days: ['mon', 'tue', 'fri'], timeZone: 'Europe/London', weeksAhead: 4 },
});
