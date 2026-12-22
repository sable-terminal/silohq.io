// Usage messages on bus-durable topic metering.usage (spec 9.2), which metering consumes.
//
// storage_measured: bytes held, scanned and egressed per Silo and store, with the provider
// cost at the actual regional rate for the interval since the previous measurement (spec
// 67.6, 68.8, 69.7, 74.1). Siloes Capture, Siloes Import, the index builder and BigQuery
// metering write it to their outbox; metering records it in billing.storage_measurements
// from the first day a Silo exists. Counts and costs only, never a value.

import { z } from 'zod';

const bytes = z.string().regex(/^\d{1,19}$/);
const cost = z.string().regex(/^\d{1,8}(\.\d{1,6})?$/);

export const storageMeasuredMessage = {
  topic: 'metering.usage',
  name: 'storage_measured',
  version: 1,
  schema: z.strictObject({
    organisationId: z.uuid(),
    /** The producer's identifier for this measurement; the row keeps it. */
    measurementId: z.uuid(),
    siloId: z.uuid(),
    store: z.enum(['postgres', 'gcs', 'bigquery', 'index', 'data_silo']),
    bytesHeld: bytes,
    bytesScanned: bytes.default('0'),
    bytesEgressed: bytes.default('0'),
    /** Equals costStorage + costCompute + costEgress, shown per line on the invoice (74.1). */
    providerCost: cost,
    costStorage: cost.default('0'),
    costCompute: cost.default('0'),
    costEgress: cost.default('0'),
    /** Billing period, YYYY-MM. */
    period: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
    measuredAt: z.iso.datetime({ offset: true }),
  }),
} as const;

export type StorageMeasured = z.infer<typeof storageMeasuredMessage.schema>;

// data_silo_compute_used (ENG-692; Tommy, 22 December 2026, D-16): one statement or load Silo ran in an organisation's
// Data Silo, with how long it ran in the engine. Written by warehouse-access in the transaction that finishes the run;
// metering records it once in billing.compute_usage, checks the compute allowance and tells admins at 80% and 100%.
export const dataSiloComputeUsedMessage = {
  topic: 'metering.usage',
  name: 'data_silo_compute_used',
  version: 1,
  schema: z.strictObject({
    organisationId: z.uuid(),
    kind: z.enum(['statement', 'load']),
    /** The statement or load. */
    sourceId: z.uuid(),
    /** Who ran it. */
    membershipId: z.uuid(),
    elapsedMs: z.int().min(0).max(Number.MAX_SAFE_INTEGER),
    startedAt: z.iso.datetime({ offset: true }),
    finishedAt: z.iso.datetime({ offset: true }),
  }),
} as const;

export type DataSiloComputeUsed = z.infer<typeof dataSiloComputeUsedMessage.schema>;
