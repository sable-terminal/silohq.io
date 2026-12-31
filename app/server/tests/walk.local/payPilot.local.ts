// ENG-774 walk only: stands in for the card payment billing would take on a local Silo (which runs no billing): the
// pilot is recorded as billing records it at sign-up, then started by billing's own beginPilot.
import pg from 'pg';
import { selfServePilotFeeMinor, PILOT_TERMS } from '../../src/contracts/billing/pilot.contract.ts';
import { pilotRepo } from '../../src/repos/billing/index.repo.ts';
import { beginPilot } from '../../src/services/billing/pilots.service.ts';
import { uuidv7 } from '../../src/utils/id.util.ts';
const slug = process.argv[2]!;
const seats = Number(process.argv[3] ?? 5);
const db = new pg.Client({ connectionString: 'postgres://postgres:postgres@127.0.0.1:55432/silo_try_4100_cell' });
await db.connect();
try {
  await db.query('begin');
  const { rows: [org] } = await db.query('select id, billing_status from iam.organisations where slug = $1', [slug]);
  await db.query(`select set_config('app.org_id', $1, true)`, [org.id]);
  const fee = selfServePilotFeeMinor(seats);
  const pilot = await pilotRepo.insert(db, {
    id: uuidv7(), organisationId: org.id, status: 'awaiting_payment', payment: 'card', purchaseOrder: null, seats, months: PILOT_TERMS.selfServe.months,
    weeks: null, conversionWindowDays: PILOT_TERMS.conversionWindowDays, feeMinor: String(fee), creditMinor: String(fee), currency: PILOT_TERMS.currency,
    startedBy: 'signup', startedByOperatorId: null, stripeCustomerId: 'cus_walk_local',
  });
  const started = await beginPilot(db, pilot, new Date(), uuidv7());
  await db.query('commit');
  const { rows: [after] } = await db.query('select billing_status, plan from iam.organisations where id = $1', [org.id]);
  console.log({ before: org.billing_status, after, pilot: { status: started.status, seats: started.seats, endsAt: started.endsAt, fee } });
} catch (error) {
  await db.query('rollback');
  throw error;
} finally {
  await db.end();
}
