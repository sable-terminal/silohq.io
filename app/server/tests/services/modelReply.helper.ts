// ENG-783: a scripted model's reply as a model honouring the schema it was sent gives it. Compile requires a plan's
// aggregate (null for none), so a plan written without one, as the tests' replies were before, is sent with it null.

/** The reply with aggregate: null on every plan (an object with nodes) that leaves it out. */
export function asSchemaSays(reply: unknown): unknown {
  if (Array.isArray(reply)) return reply.map(asSchemaSays);
  if (reply === null || typeof reply !== 'object') return reply;
  const out = Object.fromEntries(Object.entries(reply as Record<string, unknown>).map(([k, v]) => [k, asSchemaSays(v)]));
  const plan = Array.isArray(out['nodes']) && (out['nodes'] as unknown[]).every((n) => n !== null && typeof n === 'object' && 'objectType' in n);
  return plan && !('aggregate' in out) ? { ...out, aggregate: null } : out;
}
