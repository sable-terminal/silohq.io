// The Warehouse (spec 69.12 to 69.23): Silo's own BigQuery warehouse for an organisation
// that has none. The cell's siloes project and location are BIGQUERY_PROJECT_ID and
// BIGQUERY_LOCATION (storage.config.ts); these are the Warehouse's own settings.
//
// - Writers: the service accounts that alone hold access to a Warehouse dataset (69.13
//   step 4: the cell's capture and import accounts, and the warehouse services'). Members
//   in IAM form, such as serviceAccount:siloes-capture@project.iam.gserviceaccount.com.
// - The folder and billing account a new project is created under (one folder per cell).
// - Sync and reconciliation intervals, and the rows one write carries.
// - The longest a person's own statement in the organisation's Data Silo may run (ENG-687).
// - The compute an organisation's Data Silo may use before Silo staff record the allowance on its contract (ENG-692;
//   Tommy, 22 December 2026, D-16): counted from its first statement and never renewed. Three hours is this build's
//   choice.
// - How long an export from the Data Silo is kept for its person to download (ENG-703). Seven days is this build's choice.

import { z } from 'zod';
import { parseSection, read, zList, zPositiveInt, type Env } from './env.config.ts';

const member = z.string().regex(/^(serviceAccount|user|group):[^\s,]{3,254}$/, 'must be an IAM member such as serviceAccount:name@project.iam.gserviceaccount.com');

const schema = z.object({
  writerMembers: z.array(member).max(20).default([]),
  folderId: z.string().regex(/^\d{6,20}$/, 'must be a folder number').optional(),
  billingAccountId: z.string().regex(/^[0-9A-F]{6}-[0-9A-F]{6}-[0-9A-F]{6}$/, 'must be a billing account id').optional(),
  syncIntervalSeconds: zPositiveInt(7 * 86_400).default(3_600),
  reconcileIntervalSeconds: zPositiveInt(30 * 86_400).default(86_400),
  reconcileSample: zPositiveInt(1_000).default(50),
  batchRows: zPositiveInt(10_000).default(500),
  accessCheckSeconds: zPositiveInt(86_400).default(300),
  followIntervalSeconds: zPositiveInt(86_400).default(900),
  dataSiloStatementTimeoutSeconds: zPositiveInt(86_400).default(900),
  dataSiloStartingComputeSeconds: zPositiveInt(100 * 3_600).default(3 * 3_600),
  dataSiloExportKeptDays: zPositiveInt(365).default(7),
});

export interface WarehouseConfig {
  /** IAM members granted write access to every Warehouse dataset, and nobody else. */
  writerMembers: string[];
  folderId: string | undefined;
  billingAccountId: string | undefined;
  /** How often a Warehouse table without a change stream is re-read (spec 69.15). */
  syncIntervalSeconds: number;
  /** How often row counts and a sample of keys are compared with the sources. */
  reconcileIntervalSeconds: number;
  /** Keys compared per table at each reconciliation. */
  reconcileSample: number;
  /** Rows one write statement carries. */
  batchRows: number;
  /** How often live direct SQL grants are checked against markings (spec 69.16). */
  accessCheckSeconds: number;
  /** How often each Warehouse follows the C.H.A.O.S map: the types, properties and links it keeps (ENG-680). */
  followIntervalSeconds: number;
  /** The longest a person's own statement in the Data Silo may run (ENG-687); the engine's own default is 900. */
  dataSiloStatementTimeoutSeconds: number;
  /** The Data Silo compute an organisation may use before an allowance is recorded from its contract (ENG-692). */
  dataSiloStartingComputeSeconds: number;
  /** How long an export from the Data Silo is kept for its person to download, in days (ENG-703). */
  dataSiloExportKeptDays: number;
}

export function loadWarehouseConfig(env: Env, problems: string[]): WarehouseConfig | undefined {
  const parsed = parseSection(schema, {
    writerMembers: read(env, 'WAREHOUSE_WRITER_MEMBERS') === undefined ? undefined : zList.parse(read(env, 'WAREHOUSE_WRITER_MEMBERS')),
    folderId: read(env, 'WAREHOUSE_FOLDER_ID'),
    billingAccountId: read(env, 'WAREHOUSE_BILLING_ACCOUNT_ID'),
    syncIntervalSeconds: read(env, 'WAREHOUSE_SYNC_INTERVAL_SECONDS'),
    reconcileIntervalSeconds: read(env, 'WAREHOUSE_RECONCILE_INTERVAL_SECONDS'),
    reconcileSample: read(env, 'WAREHOUSE_RECONCILE_SAMPLE'),
    batchRows: read(env, 'WAREHOUSE_BATCH_ROWS'),
    accessCheckSeconds: read(env, 'WAREHOUSE_ACCESS_CHECK_SECONDS'),
    followIntervalSeconds: read(env, 'WAREHOUSE_FOLLOW_INTERVAL_SECONDS'),
    dataSiloStatementTimeoutSeconds: read(env, 'DATA_SILO_STATEMENT_TIMEOUT_SECONDS'),
    dataSiloStartingComputeSeconds: read(env, 'DATA_SILO_STARTING_COMPUTE_SECONDS'),
    dataSiloExportKeptDays: read(env, 'DATA_SILO_EXPORT_KEPT_DAYS'),
  }, {
    writerMembers: 'WAREHOUSE_WRITER_MEMBERS', folderId: 'WAREHOUSE_FOLDER_ID', billingAccountId: 'WAREHOUSE_BILLING_ACCOUNT_ID',
    syncIntervalSeconds: 'WAREHOUSE_SYNC_INTERVAL_SECONDS', reconcileIntervalSeconds: 'WAREHOUSE_RECONCILE_INTERVAL_SECONDS',
    reconcileSample: 'WAREHOUSE_RECONCILE_SAMPLE', batchRows: 'WAREHOUSE_BATCH_ROWS', accessCheckSeconds: 'WAREHOUSE_ACCESS_CHECK_SECONDS',
    followIntervalSeconds: 'WAREHOUSE_FOLLOW_INTERVAL_SECONDS', dataSiloStatementTimeoutSeconds: 'DATA_SILO_STATEMENT_TIMEOUT_SECONDS',
    dataSiloStartingComputeSeconds: 'DATA_SILO_STARTING_COMPUTE_SECONDS', dataSiloExportKeptDays: 'DATA_SILO_EXPORT_KEPT_DAYS',
  }, problems);
  return parsed === undefined ? undefined : {
    ...parsed, folderId: parsed.folderId ?? undefined, billingAccountId: parsed.billingAccountId ?? undefined,
  };
}
