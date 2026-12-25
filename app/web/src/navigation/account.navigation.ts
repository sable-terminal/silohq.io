// The person's own pages (the profile menu), and the homes of what the workspace frame and the
// pages before sign-in call: neither is a sidebar section, but each capability still has one.

import type { RouteName } from '../api/client.api.ts';
import type { Place } from './types.navigation.ts';

export const ACCOUNT: readonly Place[] = [
  {
    id: 'profile', label: 'Profile', href: '/account/profile/', icon: 'user', purpose: 'Your name, email and password.',
    does: ['See your name and email', 'Change your password'], keywords: ['password', 'name', 'email'],
    routes: ['changeOwnPassword'],
  },
  {
    id: 'security', label: 'Security', href: '/account/security/', icon: 'lock', purpose: 'How you sign in: second factors, security keys and linked identities.',
    does: ['Add an authenticator app or security key', 'Remove a second factor', 'Link and unlink sign-in identities'], keywords: ['mfa', '2fa', 'totp', 'passkey', 'webauthn', 'security key'],
    routes: ['listMfaFactors', 'removeMfaFactor', 'startTotpEnrolment', 'confirmTotpEnrolment', 'startSecurityKeyRegistration', 'confirmSecurityKeyRegistration',
      'listIdentities', 'unlinkIdentity', 'startSsoLink'],
  },
  {
    id: 'devices', label: 'Notifications and devices', href: '/account/devices/', icon: 'bell', purpose: 'Where Silo sends your notifications.',
    does: ['See and remove the devices that receive push notifications', 'Allow notifications in this browser'], keywords: ['push', 'mobile', 'tablet', 'browser', 'install'],
    routes: ['listPushDevices', 'registerPushDevice', 'removePushDevice', 'readWebPushKey'],
  },
  {
    id: 'model', label: 'Your model', href: '/account/model/', icon: 'ontology',
    purpose: 'Your own names, calculations and metrics for what Silo shows, used for you alone, what Silo has learned from how you work, and who has looked at them.',
    does: ['Call a kind of thing, a column, a link or a metric by your own name', 'Add a calculation of your own, such as days late', 'Make a metric of your own',
      'Put a saved set in your model, so Ask understands it by name',
      'Change or remove your names, calculations and metrics', 'See what Silo has learned from how you work, switch it off or reset it',
      'Add a spreadsheet or a document of your own, seen by you alone, and ask about it', 'Make a system you connected yours alone',
      'Share a calculation, metric or your own data with a colleague, a team or everyone', 'Add what a colleague shared to your own model', 'Propose a calculation, metric, name or set of yours to the organisation',
      'See which administrators looked at your model'],
    keywords: ['names', 'my words', 'rename', 'call', 'vocabulary', 'personal', 'own model', 'calculation', 'formula', 'column', 'measure', 'metric', 'kpi', 'set', 'my sets', 'lens',
      'learning', 'learned', 'most used', 'upload', 'spreadsheet', 'csv', 'excel', 'pdf', 'document', 'my data', 'own data', 'share with team', 'usage', 'personalise', 'adapt', 'reset', 'privacy'],
    routes: ['proposeMyName', 'proposeMyCalculation', 'proposeMySet', 'giveMySource', 'readMyModel', 'setMyName', 'removeMyName', 'saveMyCalculation', 'removeMyCalculation', 'saveMyMetric', 'removeMyMetric', 'addMySet', 'removeMySet',
      // Stage 4: what Silo learns from how they work (counted from every page, through the frame).
      'readMyLearning', 'setMyLearning', 'resetMyLearning',
      // Stage 5: their own data.
      'addMyFile', 'replaceMyFile', 'listMySources', 'removeMySource', 'listMyOwnableConnections', 'makeConnectionMine',
      // Stage 6: sharing, and proposing to the organisation.
      'listMyShares', 'shareMyElement', 'removeMyShare', 'copySharedElement', 'proposeMyMetric', 'shareMySource', 'unshareMySource',
      // Lenses folded in (stage 3): what an older Lens kept is listed here; their decisions on findings are made on Findings.
      'listRecognitionLenses', 'listSharedRecognitionLenses', 'createRecognitionLens', 'copyRecognitionLens', 'openRecognitionLens', 'updateRecognitionLens',
      'shareRecognitionLens', 'listRecognitionLensShares', 'revokeRecognitionLensShare', 'recordRecognitionLensDisposition'],
  },
  {
    id: 'allowance', label: 'Allowance', href: '/account/allowance/', icon: 'chart', purpose: 'How much of today\'s model allowance you have used.',
    does: ['See your daily allowance and use'], keywords: ['tokens', 'ai usage', 'limit'],
    routes: ['readOwnAllowance'],
  },
  {
    // Developer Mode (ENG-722, ENG-723): for holders of developer.use, the Developer role an Admin gives.
    id: 'developer', label: 'Developer', href: '/account/developer/', icon: 'code', permission: 'developer.use',
    purpose: 'Use Silo from code and tools as yourself: credentials, applications and signed-in tools that do only what you can.',
    does: ['Make a credential for a script, notebook, pipeline or tool, choosing what it may read and change', 'See when each was last used',
      'Rotate a credential\'s secret', 'Revoke a credential', 'Limit the addresses a credential may be used from', 'Register an internal tool so people sign in to it as themselves (OAuth)',
      'See the tools you signed in to, the Silo CLI and AI tools among them, and sign one out',
      'Download an SDK for TypeScript, Python, Go or Rust', 'Download Silo\'s CLI and sign in to this Silo from the command line'],
    keywords: ['api', 'developer', 'credential', 'token', 'key', 'secret', 'client id', 'bearer', 'sdk', 'code', 'script', 'automation', 'programmatic',
      'oauth', 'application', 'mcp', 'cli', 'signed in', 'consent', 'refresh token', 'client library', 'typescript', 'javascript', 'python', 'go', 'golang', 'rust', 'command line', 'terminal', 'shell'],
    routes: ['listDeveloperCredentials', 'createDeveloperCredential', 'revokeDeveloperCredential', 'rotateDeveloperCredential', 'updateDeveloperCredential',
      'listOAuthApplications', 'createOAuthApplication', 'revokeOAuthApplication', 'rotateOAuthApplicationSecret', 'listOAuthGrants', 'revokeOAuthGrant',
      'readDeveloperIdentity', 'readDeveloperTerms'],
  },
  {
    // Developer Mode's API explorer (ENG-730): this Silo's specification, tried as the person, with code to copy.
    id: 'apiexplorer', label: 'API explorer', href: '/account/api-explorer/', icon: 'search', permission: 'developer.use',
    purpose: 'Every operation you can call from code: find one by what it does, try it as yourself, and copy code that does the same.',
    does: ['Find an operation by any word of its name, path or description', 'See what it takes, what it needs and whether it changes things',
      'Try it as yourself, under the same checks as Silo\'s pages (a change asks first)', 'Copy the same call for Silo\'s CLI, curl, TypeScript, Python or Go'],
    keywords: ['api', 'explorer', 'openapi', 'swagger', 'try it', 'operations', 'endpoints', 'routes', 'playground', 'reference', 'curl', 'developer'],
    routes: [],
  },
  {
    // Developer Mode's documentation (ENG-731): the guides in docs/developer, and every error code.
    id: 'developerdocs', label: 'Developer docs', href: '/account/developer-docs/', icon: 'help', permission: 'developer.use',
    purpose: 'How to use Silo from code: credentials and sign-in, the API, the SDKs and the CLI, errors, limits, examples and the terms.',
    does: ['Read a guide, from making a first call to receiving signed events', 'Copy any code a guide shows',
      'Find any error code Silo can answer with, and its HTTP status'],
    keywords: ['docs', 'documentation', 'guides', 'api reference', 'authentication', 'oauth', 'scopes', 'rate limits', 'error codes', 'idempotency',
      'pagination', 'webhooks', 'sdk', 'cli', 'terms', 'developer'],
    routes: [],
  },
  {
    // Developer Mode's code examples (ENG-730): what people do most from code, in each language.
    id: 'codeexamples', label: 'Code examples', href: '/account/code-examples/', icon: 'code', permission: 'developer.use',
    purpose: 'Code for what people do most from code: a query, proposing an Action, Data Silo SQL, a simulation, following a job and receiving events.',
    does: ['Copy an example in TypeScript, Python or Go, on the SDKs this Silo serves', 'Copy the same with Silo\'s CLI', 'See what each example reads from the environment'],
    keywords: ['examples', 'samples', 'snippets', 'code', 'sdk', 'typescript', 'python', 'go', 'cli', 'webhook signature', 'how to', 'developer'],
    routes: [],
  },
  {
    // Developer Mode's usage and request history (ENG-726): a person's own, or everyone's for a holder of developer.manage.
    id: 'developerusage', label: 'Developer usage', href: '/account/developer-usage/', icon: 'chart', permission: 'developer.use',
    purpose: 'What your credentials and signed-in tools did: requests and failures each day, the tokens their work was charged, and each request.',
    does: ['See requests and failures per day', 'See each credential and tool with its requests, failures, speed and the tokens it was charged',
      'See the routes called most and the errors seen most', 'Look through every request, filtered by credential, route, outcome or error',
      'Copy a request\'s reference, which its audit events carry', 'See everyone\'s, if you manage Developer Mode'],
    keywords: ['api', 'usage', 'requests', 'calls', 'errors', 'failures', 'rate limit', 'credits', 'tokens', 'charged', 'history', 'logs', 'request log',
      'developer', 'credential', 'correlation', 'latency'],
    routes: ['readDeveloperUsage', 'listDeveloperRequests', 'listDeveloperCredits'],
  },
  {
    id: 'organisations', label: 'Organisations', href: '/account/organisations/', icon: 'building', purpose: 'The organisations you belong to.',
    does: ['Switch organisation'], keywords: ['switch', 'tenant', 'workspace'],
    routes: ['listMyMemberships', 'switchMembership'],
  },
];

/** The workspace frame: what every page shows (who, where, what may be used, notifications, search). */
export const FRAME_ROUTES: readonly RouteName[] = [
  'currentSession', 'readOwnProfile', 'readMyPermissions', 'listMyPermittedScopes', 'readRail', 'readPreferences', 'updatePreferences', 'getResidency',
  'readOrganisationLogo', 'signOut', 'signOutWithProvider', 'recordWorkspaceInteraction',
  'listNotifications', 'readNotification', 'markNotificationRead', 'acknowledgeNotification', 'readDirectory',
  // The person's shortcuts down the right of every page (D345).
  'listShortcuts', 'addShortcut', 'updateShortcut', 'removeShortcut',
  // What Silo is working on for the person, in the header (background work, 4 Dec 2026).
  'listMyBackgroundJobs', 'readBackgroundJob', 'cancelBackgroundJob',
  // What the person used, counted for what Silo learns from how they work (their own model, stage 4).
  'recordMyUses',
];

/**
 * The pages in the sign-in frame: signing in, its second step, signing up, resetting a password, accepting an invitation,
 * setting up a contract organisation from its link;
 * and, signed in, the pages a tool sends a person to (ENG-723): allowing a tool, and a device's code.
 */
export const ENTRY_ROUTES: readonly RouteName[] = [
  'signIn', 'verifyMfa', 'signInOptions', 'startSignInBySso', 'completeOidc', 'completeSaml', 'startSecurityKeyAssertion', 'verifySecurityKeyAssertion',
  'requestPasswordReset', 'resetPassword', 'acceptInvitation', 'startSignup', 'completeSignup', 'submitEnterpriseEnquiry',
  // ENG-747: a contract organisation's first administrator, from the link Silo staff sent.
  'readOrganisationClaim', 'completeOrganisationClaim',
  'readOAuthAuthorisation', 'decideOAuthAuthorisation', 'readDeviceAuthorisation', 'decideDeviceAuthorisation',
];
