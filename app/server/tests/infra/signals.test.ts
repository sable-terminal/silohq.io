// Process signals reach the cell's monitoring (ENG-758): each gauge a service keeps for the Fleet agent is also an
// OpenTelemetry gauge, silo.<name>, read when metrics are collected, so the cell can page on it.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { metrics } from '@opentelemetry/api';
import { MeterProvider, MetricReader } from '@opentelemetry/sdk-metrics';
import { createRequestSignals } from '../../src/infra/signals.infra.ts';

class TestReader extends MetricReader {
  protected override async onForceFlush(): Promise<void> {}
  protected override async onShutdown(): Promise<void> {}
}
const reader = new TestReader();
metrics.setGlobalMeterProvider(new MeterProvider({ readers: [reader] }));

async function collected(name: string): Promise<number[]> {
  const { resourceMetrics } = await reader.collect();
  return resourceMetrics.scopeMetrics.flatMap((scope) => scope.metrics)
    .filter((metric) => metric.descriptor.name === name)
    .flatMap((metric) => metric.dataPoints.map((point) => point.value as number));
}

test('a process signal is a gauge for monitoring, the same value the Fleet agent reads', async () => {
  let oldest = 42;
  const signals = createRequestSignals();
  signals.gauge('audit_outbox_oldest_seconds', async () => oldest);
  assert.deepEqual(await collected('silo.audit_outbox_oldest_seconds'), [42]);
  assert.equal((await signals.snapshot()).gauges['audit_outbox_oldest_seconds'], 42);
  oldest = 301;
  assert.deepEqual(await collected('silo.audit_outbox_oldest_seconds'), [301]);
});

test('a signal with no value is left out, and one that fails is not reported', async () => {
  const signals = createRequestSignals();
  signals.gauge('redis_state_keys_without_ttl', async () => undefined);
  signals.gauge('credential_unwraps_5m', async () => { throw new Error('the ledger is unreachable'); });
  assert.deepEqual(await collected('silo.redis_state_keys_without_ttl'), []);
  assert.deepEqual(await collected('silo.credential_unwraps_5m'), []);
});
