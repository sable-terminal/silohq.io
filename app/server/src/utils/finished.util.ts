// ENG-817: whether a record is finished (completed, shipped, closed, cancelled), from its own status, for any system: a
// scenario walks what is still to happen, never every job and order ever made (the ENG-804 trial: a week's outage at one
// site reached 273 records, every one made there, where 36 orders were still open). Read from the type's own status
// field (status, state or stage, or one prefixed with the type's own name, ORDER_STATUS on orders: never another's, as a
// PAYMENT_STATUS of "paid" says nothing of whether the order has shipped) and its value's words, written out or as older
// systems abbreviate them (CLSD, CMPL, TECO). A value saying the work is done only in part ("Partially shipped") or not
// yet ("Ready to ship", "Awaiting delivery") is not finished; nor is anything unclear: where in doubt, the record is
// walked, as every record was before. A type with no status field has nothing finished.

/** A type's own status, state or stage, as named (or abbreviated) in most systems. */
const STATUS_NAMES = /^(status|state|stage|phase|lifecycle|lifecycle_?(status|state|stage)|stat|sts|status_?(code|cd)|state_?code)$/i;
const PREFIXED = /^(.+?)_?(status|state|stage|stat|sts)$/i;

/** Words a finished record's status starts with, written out or abbreviated. */
const FINISHED = new Set([
  'complete', 'completed', 'cmpl', 'cmplt', 'compl', 'closed', 'clsd', 'cls', 'done', 'finished', 'fin', 'shipped', 'shpd', 'dispatched',
  'delivered', 'dlvd', 'dlv', 'cancelled', 'canceled', 'cancld', 'cncl', 'cncld', 'cnl', 'canc', 'void', 'voided', 'invoiced', 'billed',
  'paid', 'settled', 'resolved', 'fulfilled', 'fulfiled', 'received', 'rcvd', 'archived', 'teco', 'dlfl', 'rejected', 'lost', 'expired',
  'superseded', 'scrapped', 'retired', 'terminated', 'posted', 'ended', 'withdrawn', 'obsolete',
]);
/** Words that make a status not finished, wherever they come: in part, not yet, or begun again. */
const NOT_YET = new Set([
  'partially', 'partial', 'part', 'partly', 'not', 'un', 'non', 'awaiting', 'await', 'pending', 'ready', 'to', 'in', 'being', 'pre', 'open',
  'reopened', 're', 'due', 'planned', 'scheduled', 'queued', 'waiting', 'about', 'unless', 'except', 'outstanding', 'backorder',
  'backordered', 'hold', 'held',
]);
/** Words before the status word that leave it as it is ("Fully shipped"). */
const LEADING = new Set(['fully', 'all', 'completely', 'entirely', 'order', 'job', 'status', 'is']);

const words = (text: string): string[] => text.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w !== '');
const squash = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]/g, '');
const singular = (name: string): string => squash(name).replace(/(ies)$/, 'y').replace(/(ses|xes|ches|shes)$/, (m) => m.slice(0, -2)).replace(/s$/, '');

/** Whether a status value says the record is finished: its first word (after "fully" and the like) a finished one, and no word saying in part or not yet. */
export function isFinishedValue(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const said = words(value);
  if (said.length === 0 || said.some((w) => NOT_YET.has(w))) return false;
  const first = said.find((w) => !LEADING.has(w));
  return first !== undefined && FINISHED.has(first);
}

interface TypeLike { apiName: string; displayName?: string; properties: readonly { identityId: string; apiName: string; dataType: string; status: string }[] }

/**
 * The type's own status property: named status, state or stage outright, or prefixed with the type's own name (ORDER_STATUS
 * on orders, WO_STATUS on work orders); undefined where it has none, or none that is its own.
 */
export function statusPropertyOf<T extends TypeLike>(type: T): T['properties'][number] | undefined {
  const text = type.properties.filter((p) => p.status !== 'retired' && p.dataType === 'string');
  const plain = text.find((p) => STATUS_NAMES.test(p.apiName));
  if (plain !== undefined) return plain;
  const own = [singular(type.apiName), ...(type.displayName === undefined ? [] : [singular(type.displayName)])];
  const initials = (type.displayName ?? type.apiName).split(/[^A-Za-z0-9]+|(?=[A-Z])/).filter((w) => w !== '').map((w) => w[0]!.toLowerCase()).join('');
  return text.find((p) => {
    const prefix = PREFIXED.exec(p.apiName)?.[1];
    if (prefix === undefined) return false;
    const mine = singular(prefix);
    return mine !== '' && (own.some((o) => o === mine || (mine.length >= 3 && o.startsWith(mine)) || (o.length >= 3 && mine.startsWith(o))) || (initials.length >= 2 && mine === initials));
  });
}
