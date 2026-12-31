// The titles failures are said in (ENG-858: short and plain, never how Silo works inside), so a walk of every page can
// tell a page that failed from one that loaded (tests/deployments.test.ts).

export const FAILURE_TITLES = {
  leftOut: 'Not part of this Silo',
  unknown: 'Something went wrong',
  offline: 'You\'re offline',
  timeout: 'Taking too long',
  unauthenticated: 'Signed out',
  mfa: 'Confirm it\'s you',
  forbidden: 'No access',
  notFound: 'Not found',
  paused: 'Changes are paused',
  refused: 'Can\'t do that',
  overloaded: 'Silo is busy',
  unavailable: 'Can\'t reach a system',
  invalid: 'Couldn\'t do that',
  askOff: 'Ask isn\'t set up',
} as const;
