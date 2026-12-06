// The server's health: up when it can answer. Nothing it depends on is checked yet, since it
// depends on nothing.

import type { HealthResponse } from '../../contracts/health/health.contract.ts';

export function readHealth(): HealthResponse {
  return { status: 'ok', service: 'website-server' };
}
