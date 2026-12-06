// The health endpoint's handler: the service's answer, checked against its contract.

import type { RequestHandler } from 'express';
import { healthResponse } from '../../contracts/health/health.contract.ts';
import { readHealth } from '../../services/health/health.service.ts';

export const getHealth: RequestHandler = (_req, res) => {
  res.json(healthResponse.parse(readHealth()));
};
