// Where enquiries are kept: Postgres where ENQUIRIES_DATABASE_URL is set (hosted), else the SQLite file (a person's
// machine). Returns the repository and how to close what it opened.

import type { Config } from '../config/index.config.ts';
import { createEnquiryRepo, createPostgresEnquiryRepo, type EnquiryRepo } from '../repos/enquiry.repo.ts';
import { openPostgres } from './postgres.infra.ts';
import { openDatabase } from './sqlite.infra.ts';

export async function openEnquiryStore(config: Config): Promise<{ repo: EnquiryRepo; kind: 'postgres' | 'sqlite'; close(): Promise<void> }> {
  if (config.enquiries.databaseUrl !== undefined) {
    const pool = await openPostgres(config.enquiries.databaseUrl);
    return { repo: createPostgresEnquiryRepo(pool), kind: 'postgres', close: () => pool.end() };
  }
  const db = openDatabase(config.enquiries.dbPath);
  return { repo: createEnquiryRepo(db), kind: 'sqlite', close: async () => { db.close(); } };
}
