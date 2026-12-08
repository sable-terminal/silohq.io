// Where enquiries and consultations are kept: Postgres where ENQUIRIES_DATABASE_URL is set (hosted), else the SQLite
// file (a person's machine). Returns the repositories and how to close what it opened.

import type { Config } from '../config/index.config.ts';
import { createConsultationRepo, createPostgresConsultationRepo, type ConsultationRepo } from '../repos/consultation.repo.ts';
import { createEnquiryRepo, createPostgresEnquiryRepo, type EnquiryRepo } from '../repos/enquiry.repo.ts';
import { openPostgres } from './postgres.infra.ts';
import { openDatabase } from './sqlite.infra.ts';

export interface Store {
  repo: EnquiryRepo;
  consultations: ConsultationRepo;
  kind: 'postgres' | 'sqlite';
  close(): Promise<void>;
}

export async function openEnquiryStore(config: Config): Promise<Store> {
  if (config.enquiries.databaseUrl !== undefined) {
    const pool = await openPostgres(config.enquiries.databaseUrl);
    return { repo: createPostgresEnquiryRepo(pool), consultations: createPostgresConsultationRepo(pool), kind: 'postgres', close: () => pool.end() };
  }
  const db = openDatabase(config.enquiries.dbPath);
  return { repo: createEnquiryRepo(db), consultations: createConsultationRepo(db), kind: 'sqlite', close: async () => { db.close(); } };
}
