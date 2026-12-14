// D327: a browser connection's manifest, for the tests: a sign-in, a paged table of orders, and
// each order's own page.

const login = {
  strategy: 'username_password',
  fields: [{ name: 'username', kind: 'public', label: 'User', role: 'username' }, { name: 'password', kind: 'secret', label: 'Password', role: 'password' },
    { name: 'otp', kind: 'secret', label: 'Authenticator secret', role: 'otp_secret' }],
};

/** RFC 6238's SHA-1 secret, as an authenticator takes it. */
export const OTP_SEED = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';

export const browserManifest = (base: string, overrides: Record<string, unknown> = {}) => ({
  schemaVersion: '1', identity: { name: 'Ledger', provider: 'Example', version: '1.0.0' },
  transport: { viaAgent: true, baseUrl: base },
  protocol: {
    kind: 'browser',
    signIn: [
      { do: 'goto', url: '/login' }, { do: 'fill', selector: '#user', login: 'username' }, { do: 'fill', selector: '#pass', login: 'password' },
      { do: 'fill', selector: '#code', login: 'otp' },
      { do: 'click', selector: 'button', text: 'Sign in' }, { do: 'expect', selector: 'h1', text: 'Orders', timeoutMs: 3000 },
    ],
  },
  params: [{ name: 'branch', label: 'Branch', required: true }],
  auth: login,
  objects: [{
    name: 'orders', identifier: ['id'],
    fields: [
      { name: 'id', type: 'string', path: 'number' }, { name: 'customer', type: 'string' }, { name: 'total', type: 'number' },
      { name: 'placed', type: 'date', format: 'dmy' }, { name: 'active', type: 'boolean' },
    ],
    source: {
      kind: 'browser',
      steps: [
        { do: 'goto', url: '/orders?branch={params.branch}&placed_from={filter.placed.gte}&sort={sort.placed}' },
        { do: 'table', selector: '#orders', columns: { number: { column: 'Order No' }, customer: { column: 'Customer' }, total: { column: 'Total' },
          placed: { column: 'Placed' }, active: { column: 'Active' } }, next: { selector: 'a.next' } },
      ],
      record: [
        { do: 'goto', url: '/order/{identifier}' },
        { do: 'read', selector: '#number', field: 'number' }, { do: 'read', selector: '#customer', field: 'customer' },
        { do: 'read', selector: '#total', field: 'total' }, { do: 'read', selector: '#placed', field: 'placed' }, { do: 'read', selector: '#active', field: 'active' },
      ],
    },
    pushdown: { filters: [{ field: 'id', ops: ['eq'] }, { field: 'placed', ops: ['gte'] }], sort: [{ field: 'placed' }] },
    writes: {
      update: { browser: [
        { do: 'goto', url: '/order/{identifier}/edit' },
        { do: 'fill', selector: '#total', value: '{values.total}' },
        { do: 'dialog', answer: 'accept' },
        { do: 'click', selector: 'button', text: 'Save' },
        { do: 'expect', selector: '#flash', text: 'Saved {identifier}', timeoutMs: 3000 },
      ] },
      create: { browser: [
        { do: 'goto', url: '/orders/new' },
        { do: 'fill', selector: '#customer', value: '{values.customer}' },
        { do: 'fill', selector: '#total', value: '{values.total}' },
        { do: 'click', selector: 'button', text: 'Create' },
        { do: 'expect', selector: '#flash', text: 'Created', timeoutMs: 3000 },
        { do: 'read', selector: '#ref', field: 'number' },
      ] },
      bounds: { maxRows: 10 },
    },
    ...overrides,
  }, {
    // The same orders, from the system's own export.
    name: 'exports', identifier: ['id'],
    fields: [{ name: 'id', type: 'string', path: 'Order No' }, { name: 'total', type: 'number', path: 'Total' }],
    source: { kind: 'browser', steps: [{ do: 'goto', url: '/orders/export' }, { do: 'download', selector: 'a', text: 'Export', format: 'csv' }] },
  }],
});

