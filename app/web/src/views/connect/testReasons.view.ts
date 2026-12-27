// A conformance test's reason in the person's words (spec 17): what happened, and, where it is
// theirs or the connector's to put right, what to do. The suite gives reasons as codes and
// counts (never values: rows:14, error:request.timeout, duplicates:3); each is said here once,
// so a run's page reads as sentences and its failures as a short list of fixes.

export interface SaidReason {
  /** What happened, in a phrase. */
  says: string;
  /** What to do about it, where anything can be done. */
  fix?: string;
}

// What a person can do about a connector at fault, without code: Silo rewrites the part that failed
// from what the system actually returns; a developer can still correct it by hand.
const BUILDER = 'Press Read it again on the connection\'s Overview: Silo corrects the connector from what the system returns, then runs the tests again. A developer can also correct it under Connector code.';
const SLOW = 'The system was slow to answer, or asked Silo to slow down, during this read. Press Run the tests again: a slow moment usually passes. '
  + 'If it fails the same way again, press Read it again on the connection\'s Overview so Silo corrects the slow part.';

/** Errors a read can end with, by the code after "error:" (or "classified:"). */
const ERRORS: Readonly<Record<string, SaidReason>> = {
  'request.timeout': { says: 'Reading it took longer than a read may', fix: SLOW },
  // ENG-766: the read service stopped waiting for the system (a slow public API, a large object).
  'service.timeout': { says: 'Silo stopped waiting for the system to answer', fix: SLOW },
  'connect.wall_time': { says: 'Reading it took longer than a read may', fix: SLOW },
  'connect.rows_per_source_step': {
    says: 'It returned more records than one read may hold',
    fix: 'Press Read it again on the connection\'s Overview: Silo reads a sample in smaller parts. If a whole read is still too large, ask for less in each question, or a developer can narrow it under Connector code.',
  },
  'connect.code_failed': { says: 'A custom step Silo wrote for it failed on what the system sent', fix: BUILDER },
  'connect.code_output': { says: 'A custom step Silo wrote for it gave back something Silo could not use', fix: BUILDER },
  'connect.code_requests': { says: 'A custom step Silo wrote for it asked the system for more than one read may', fix: BUILDER },
  'connect.max_pages': {
    says: 'Its paging did not stop within the pages the connector allows',
    fix: 'The connector\'s rule for the next page never says there are no more. ' + BUILDER,
  },
  // D434: left out as its person chose, so not a fault.
  scope_left_out: {
    says: 'It needs a scope this connection connects without, as you chose',
    fix: 'Once the provider allows that scope, press Ask for it again in Settings and credentials, sign in or set it up again, then press Read it again.',
  },
  'source.auth': {
    says: 'The system refused the sign-in',
    fix: 'Sign in again, or give its credentials again, in Settings and credentials.',
  },
  'source.not_found': {
    says: 'The system said the address it was asked for does not exist',
    fix: 'The connector asks for this object at the wrong path. ' + BUILDER,
  },
  'source.rate_limit': {
    says: 'The system kept saying to slow down',
    fix: 'Run the tests again in a few minutes. If it happens every time, the system allows fewer requests than the connector makes.',
  },
  'source.upstream': {
    says: 'The system answered with an error of its own',
    fix: 'Run the tests again. If it keeps failing, the system itself is unwell, or the connector sends it a request it does not accept.',
  },
  'source.bounds': { says: 'The system said the request was too large' },
  'source.validation': {
    says: 'The system refused the request as malformed',
    fix: 'The connector sends a parameter the system does not accept. ' + BUILDER,
  },
  'source_unreachable': { says: 'The system could not be reached', fix: 'Check its address, and that it is up, then run the tests again.' },
  'connection.parameter_missing': {
    says: 'It needs a value Silo was not given, such as which area or account to read',
    fix: 'Give it under Settings and credentials, or press Read it again on the connection\'s Overview so Silo reads it through the records that list those values instead.',
  },
  'connection.parameter_invalid': { says: 'A value given for it is not in the form the system needs', fix: 'Correct it under Settings and credentials, then read it again.' },
};

function said(code: string): SaidReason {
  const known = ERRORS[code];
  if (known !== undefined) return known;
  if (code.startsWith('credential.') || code.startsWith('oauth.')) {
    return { says: 'It has no usable sign-in', fix: 'Sign in, or give its credentials, in Settings and credentials.' };
  }
  if (code.startsWith('connect.expression') || code.startsWith('expression.')) {
    return { says: 'One of the connector\'s expressions failed on what the system sent', fix: BUILDER };
  }
  // Never the code alone: what is known is that it failed, and where to look.
  return { says: 'It failed in a way Silo does not explain yet', fix: `Press Read it again on the connection's Overview. If it keeps failing, contact support and quote "${code}".` };
}

const NOT_APPLICABLE: Readonly<Record<string, string>> = {
  no_identifier_filter: 'The connector declares no way to fetch one record by its identifier',
  no_paging: 'It comes in one page',
  no_source_count: 'The system gives no count to check against',
  not_provoked: 'Silo never provokes a system\'s rate limit',
  source_larger_than_one_read: 'It is larger than one read may take, so it was not read whole: its paging is checked as far as one read goes',
  no_value_to_test: 'No record had a value to test with',
  no_timestamp_field: 'It has no date or time field',
  no_numeric_field: 'It has no numeric field',
  no_credentials: 'It needs no sign-in',
  agent_custody: 'Its login is kept on the Silo Agent\'s host',
  read_by_node: 'It is read by node and range, never whole',
  // Walkthrough, 6 Dec 2026: a write the connector does not declare, said as what it cannot do.
  update_undeclared: 'The connector cannot change these records: it declares no update for them. Press Read it again on the connection\'s Overview if the system\'s documentation describes one',
  create_or_delete_undeclared: 'The connector cannot both create and remove these records: test it by changing a record instead',
  create_update_delete_undeclared: 'The connector declares no writes for these records',
};

/**
 * ENG-766: a connector the organisation did not write (certified by Silo, or shared by another organisation) is not
 * Silo's to correct for it, so its advice never sends the person to correct it: what they can do is say so.
 */
const NOT_THEIRS = 'Silo did not write this connector for you, so it cannot correct it here: run the tests again later, and if it keeps failing, '
  + 'have Silo write your own from the system\'s documentation (New connection, then Not listed?).';
const CORRECTS = /Read it again|connector builder|Connector code/;

/** A test's reason, said; own: the connector is the organisation's own (Silo wrote it for them, or they did). */
export function sayReason(outcome: 'passed' | 'failed' | 'not_applicable', reason: string | null, own = true): SaidReason {
  const r = sayReasonOf(outcome, reason);
  if (own || r.fix === undefined || !CORRECTS.test(r.fix)) return r;
  const kept = r.fix.split(/(?<=\.)\s+/).filter((s) => !CORRECTS.test(s));
  return { says: r.says, fix: [...kept, NOT_THEIRS].join(' ') };
}

function sayReasonOf(outcome: 'passed' | 'failed' | 'not_applicable', reason: string | null): SaidReason {
  if (reason === null) return { says: '' };
  const [kind, ...rest] = reason.split(':');
  const value = rest.join(':');
  switch (kind) {
    case 'rows': return { says: `Read ${value} ${value === '1' ? 'record' : 'records'}` };
    case 'pages': return { says: outcome === 'not_applicable' ? `Only ${value} ${value === '1' ? 'page' : 'pages'}: too few to check paging across pages` : `Read ${value} pages` };
    case 'error': return said(value);
    case 'classified': return {
      says: `A wrong sign-in was refused, but as ${said(value).says.toLowerCase()} rather than as a sign-in failure`,
      fix: 'Tell the connector which of the system\'s answers means the sign-in failed (its errors). ' + BUILDER,
    };
    case 'duplicates': return { says: `${value} records came back on more than one page`, fix: 'The connector\'s paging overlaps: it should continue from where the last page ended. ' + BUILDER };
    case 'type_mismatches': return { says: `${value} values did not match the types the connector declares`, fix: 'Probe it in the connector builder: it proposes the types the system really sends.' };
    case 'count': return { says: 'The system\'s own count differs from the records read', fix: 'Silo counts in memory instead of asking the system.' };
    case 'order_differs': return { says: 'The system\'s own sorting differs from Silo\'s', fix: 'Silo sorts in memory instead of asking the system.' };
    case 'windows_differ': return { says: 'The system\'s own time windows differ from Silo\'s', fix: 'Silo works them out in memory instead of asking the system.' };
    case 'value_differs': return { says: 'The system\'s own filter gave a different answer from Silo\'s', fix: 'Silo filters in memory instead of asking the system.' };
    case 'wrong_credentials_accepted': return {
      says: 'The system accepted a deliberately wrong sign-in',
      fix: 'Either it needs no sign-in for what the connector reads, or the connector sends the sign-in where the system ignores it. ' + BUILDER,
    };
    case 'max_pages': return said('connect.max_pages');
    case 'extra_fields': return { says: 'Asked for one field, it returned others too' };
    case 'empty': return { says: 'It returned no records', fix: 'If the system has records of this kind, the connector reads the wrong place. ' + BUILDER };
    case 'abandoned': return { says: 'The run stopped before it finished (Silo restarted, or it was stopped)', fix: 'Run the tests again.' };
    default: {
      const na = NOT_APPLICABLE[reason];
      return { says: na ?? reason.replaceAll('_', ' ') };
    }
  }
}

/** What each test checks, in a phrase, by its kind (the code's first two parts); the code stays for support. */
const TEST_NAME: Readonly<Record<string, string>> = {
  'error.invalid_credential': 'A wrong sign-in is refused',
  'read.list': 'Reads a sample',
  'read.field_selection': 'Reads only the fields asked for',
  'read.types': 'Values are the types declared',
  'read.identifier_unique': 'Identifiers are unique',
  'read.get': 'Fetches one record by its identifier',
  'pagination.terminates': 'Paging comes to an end',
  'pagination.traverse': 'Pages through three pages or more',
  'pagination.no_duplicates': 'No record on two pages',
  'pagination.no_gap': 'No record missed between pages',
  'filter_pushdown.filter': 'The system\'s filter matches Silo\'s',
  'filter_pushdown.sort': 'The system\'s sorting matches Silo\'s',
  'filter_pushdown.aggregate': 'The system\'s totals match Silo\'s',
  'error.not_found': 'An unknown identifier is said as not found',
  'error.rate_limit': 'Being told to slow down is understood',
  'suite.completed': 'The run finished',
  'write_verify_undo.create': 'Writes a test record and reads it back',
  'write_verify_undo.update': 'Changes it and reads it back',
  'write_verify_undo.undo': 'Takes the change back',
  'write_verify_undo.message': 'Sends a training message',
  'write_verify_undo.bulk_create': 'Writes a test record through its bulk interface and reads it back',
  'write_verify_undo.bulk_undo': 'Removes the record the bulk interface wrote',
};

/** A test's name in the person's words, or its code where it has none. */
export function testName(id: string): string {
  return TEST_NAME[id.split('.').slice(0, 2).join('.')] ?? id;
}
