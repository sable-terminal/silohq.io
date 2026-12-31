// The help centre's guides: how to do the things people come to Silo to do, step by step, each
// pointing at the places it involves. Shipped with the client (no outside help site), so they work
// on every cell. Written for the people who use Silo, in the words its pages use.

export interface Guide {
  id: string;
  title: string;
  summary: string;
  /** The places it involves, by href: the help centre lists a page's guides from these. */
  places: readonly string[];
  steps: readonly string[];
  keywords?: readonly string[];
}

export const GUIDES: readonly Guide[] = [
  {
    id: 'set-up-your-organisation',
    title: 'Set up your organisation (start here)',
    summary: 'The order to set Silo up in on your first day, as an administrator: who can get in, how, and what they may see.',
    places: ['/settings/profile/', '/settings/sso/', '/settings/scopes/', '/settings/markings/', '/settings/people/', '/connect/connections/'],
    keywords: ['first', 'start', 'admin', 'onboarding', 'getting started', 'checklist', 'new organisation'],
    steps: [
      'Settings › Name and logo: add your logo, so people know they are in the right place.',
      'Settings › Sign-in and SSO: turn on "Everyone must use a second factor" (set up your own first, under your account\'s Security). If you have an identity provider such as Microsoft Entra ID or Okta, add it here, sign in through it once yourself, then require it.',
      'Settings › Domains: add the domain your email addresses use and publish its TXT record, so people with those addresses can join through your sign-in.',
      'Settings › Teams: add the kinds of team you use (Department, Site, Team, Programme) and your teams. Roles are given in a team and apply beneath it; a department\'s admin is the Admin role given in it. Choose there who can add connections: anyone, team admins, or super admins only.',
      'Settings › Markings and clearances: if you handle classified or sensitive data, add your classifications (one press adds the UK ones) and clear people for them. Only those cleared see what carries a marking.',
      'Settings › Members and invitations: invite your administrators and team leads, each with a role and a scope. Open invitations are listed there until accepted, and can be withdrawn.',
      'Connections: connect your first system, then turn it into object types (see "Connect your first system").',
    ],
  },
  {
    id: 'connect-a-system',
    title: 'Connect your first system',
    summary: 'Give Silo read access to a system your organisation uses, so its records can be searched, asked about and shown in apps.',
    places: ['/connect/connections/', '/connect/agents/'],
    keywords: ['integration', 'source', 'credentials', 'oauth', 'catalogue', 'api', 'documentation'],
    steps: [
      'Go to Connections, under Manage Silo in the sidebar, and press New connection (or + New at the top, then Connection).',
      'If the system is in the list, choose it. If not, press "Not listed? Connect it from its documentation", give the system\'s name and the address of its API documentation (the developer reference), and choose the team that owns it. Silo reads the documentation and writes the connector in a minute or two.',
      'The connection\'s page then shows its steps, the next one marked. If the system needs setting up on its side first (an app registered, a key made), the page says how, step by step, with links to the right screens.',
      'Sign in or give its key on Settings and credentials when asked. A super admin decides on Access whether everyone reads through one account or each person through their own (their own mailbox, say).',
      'Press Read: Silo reads a few records of each kind, corrects the connector from what comes back, then tests it. Nothing in the system changes. If a test fails, the test run says what to do; usually Run the tests again, or Read it again.',
      'Confirm the object types it proposes (what people will call each kind of record, and what tells one apart). The connection then goes live, and Ask, Explore and apps can use it.',
      'If the system is inside your own network, set up a Silo Agent first under Connections › Agents, so Silo can reach it without opening your firewall.',
    ],
  },
  {
    id: 'secure-sign-in',
    title: 'Require a second factor, single sign-on and short sessions',
    summary: 'Make everyone use a second factor or your identity provider, and decide how long a session lasts.',
    places: ['/settings/sso/', '/account/security/'],
    keywords: ['mfa', '2fa', 'two factor', 'second factor', 'timeout', 'session', 'security', 'sso', 'lock out'],
    steps: [
      'Set up your own second factor first: your account (top right) › Security. Silo will not let you require one until you have one, so you cannot lock yourself out.',
      'Settings › Sign-in and SSO › Sign-in rules: turn on "Everyone must use a second factor". People without one set one up the next time they sign in.',
      'To require your identity provider: add it under Identity providers, turn it on, sign in through it once yourself, then turn on "Everyone must sign in through your identity provider".',
      'Set how long a session may be idle, and how long it may last at all, under Sign-in rules. Yours can only be shorter than Silo\'s; leave them empty to use Silo\'s.',
      'Every change to these rules is in the audit log under Governance › Audit log.',
    ],
  },
  {
    id: 'find-an-object',
    title: 'Find an object and see where its values come from',
    summary: 'Search across every system at once, open an object, and see each system\'s value side by side.',
    places: ['/explorer/types/', '/explorer/search/'],
    keywords: ['search', 'object view', 'disagree', 'values', 'lookup'],
    steps: [
      'Press / and type part of a name. Objects matching their title appear first; press Enter to open one.',
      'On the object\'s page, each property shows the value every system holds. Where systems disagree, Silo says so rather than choosing.',
      'Links take you to related objects; the timeline shows what changed, and findings show what Recognition noticed about it.',
      'To browse a whole type instead, go to Explore, choose the type on the left and narrow it with Filter.',
    ],
  },
  {
    id: 'ask-a-question',
    title: 'Ask a question about your data',
    summary: 'Ask in plain language and get an answer that says where every figure came from.',
    places: ['/ask/threads/', '/ask/views/', '/ask/dashboard/'],
    keywords: ['ai', 'question', 'natural language', 'answer', 'chat', 'document', 'version', 'undo'],
    steps: [
      'Open the Ask panel on the right of any page (Ctrl J), or go to Ask in the sidebar.',
      'Type your question as you would ask a colleague. A question asked from a page is scoped to what that page shows.',
      'If Silo is not sure what you meant, it asks; choose the option you meant.',
      'An answer is drawn in the conversation as a summary, a picture or a table. Work on it opens it beside the conversation: rename it, and add headings and paragraphs of your own. Every change is a new version: Undo and Redo step through them, and the version menu shows any of them again.',
      'Keep it as a report to share it or export it: its figures stay live for whoever opens it. An answer you want again can also be saved; favourite a saved answer to put it on your dashboard.',
    ],
  },
  {
    id: 'propose-a-change',
    title: 'Propose a change and get it approved',
    summary: 'Change a record in a connected system through an Action, reviewed before anything is written.',
    places: ['/explorer/types/', '/governance/approvals/', '/governance/changes/'],
    keywords: ['action', 'write back', 'edit', 'approval', 'revert'],
    steps: [
      'Open the object you want to change and choose the Action from its Actions list.',
      'Fill in the Action\'s form. Silo shows exactly what would change in each system before you submit it.',
      'Approvers are told; they see the change and its reach under Approvals.',
      'Once approved and carried out, the receipt is under Governance › Changes, where the change can also be reverted.',
    ],
  },
  {
    id: 'watch-with-a-cron',
    title: 'Watch for something with a Cron',
    summary: 'Run a saved answer on a schedule and be told, or act, when its result crosses a line.',
    places: ['/governance/crons/', '/ask/views/'],
    keywords: ['alert', 'schedule', 'monitor', 'notify', 'automation'],
    steps: [
      'Save the answer you want watched (Save in Ask, or Save as a set in Explore).',
      'Press + New and choose Cron. Pick the saved answer, when it runs, and what counts as the condition being met.',
      'Choose what happens: notify people, deliver a report, or propose an Action for someone to approve.',
      'Each run is listed on the Cron; people who follow it see its runs on their Home briefing.',
    ],
  },
  {
    id: 'invite-your-team',
    title: 'Invite your team and give them roles',
    summary: 'Add people to your organisation and decide what each of them may do.',
    places: ['/settings/people/', '/settings/roles/', '/settings/scopes/', '/settings/seats/'],
    keywords: ['users', 'members', 'permissions', 'roles', 'access'],
    steps: [
      'Open Settings (the cog at the top right) › People › Members and invitations.',
      'Invite each person by email, with a role and, if their access should be limited to part of the organisation, a scope.',
      'They receive an email with a link; opening it lets them choose a password and join. Until then the invitation is listed under Invitations waiting, where you can send it again or withdraw it.',
      'Change what a role may do under Settings › People › Roles. Anything a person may not use appears disabled, naming the permission it needs.',
    ],
  },
  {
    id: 'single-sign-on',
    title: 'Turn on single sign-on',
    summary: 'Let your people sign in with your identity provider, and optionally require it.',
    places: ['/settings/sso/', '/settings/domains/', '/settings/scim/'],
    keywords: ['saml', 'oidc', 'entra', 'okta', 'google', 'sso', 'scim'],
    steps: [
      'Verify your email domain under Settings › Domains.',
      'Under Settings › Sign-in and SSO, add your identity provider (OIDC or SAML) with the details it gives you, and turn it on.',
      'Sign in through it yourself (your account › Security › Link), then turn on "Everyone must sign in through your identity provider" under Sign-in rules. Silo will not let you require it before you have used it.',
      'To create and remove people automatically, issue a SCIM token under Settings › People › User provisioning (SCIM).',
    ],
  },
  {
    id: 'keep-history',
    title: 'Keep the history of fields with a capture Silo',
    summary: 'Silo reads your systems where they are; a capture Silo keeps a history of the fields you choose.',
    places: ['/settings/siloes/', '/siloes/capture/', '/siloes/overview/'],
    keywords: ['history', 'time travel', 'storage', 'retention', 'audit'],
    steps: [
      'Switch Siloes on under Settings › Data › Siloes, after reading what Silo will then keep.',
      'Under Siloes › Capture, create a capture Silo and choose the types and fields to keep history for, and for how long.',
      'Each object\'s timeline then shows how those fields changed; the capture ledger lists every change kept.',
    ],
  },
  {
    id: 'what-if',
    title: 'Test a change before you make it',
    summary: 'Run a simulation over your dependency graph to see what a failure or a change would reach.',
    places: ['/simulations/list/', '/simulations/graph/', '/simulations/branches/'],
    keywords: ['simulation', 'impact', 'what if', 'monte carlo', 'dependencies'],
    steps: [
      'Make sure the dependencies that matter are confirmed under Simulations › Dependency graph: Silo only walks edges a person confirmed.',
      'Press + New and choose Simulation. Say what fails or changes, and when.',
      'Run it. The result lists what it reaches through hard edges, and what it would delay through soft ones.',
      'To try Actions safely, stage them in a branch under Simulations › Branches and compare the branch before promoting anything.',
    ],
  },
  {
    id: 'get-help',
    title: 'Get help from Silo support',
    summary: 'Raise a support ticket from inside Silo, and follow its replies.',
    places: ['/help/'],
    keywords: ['support', 'ticket', 'contact', 'problem', 'bug'],
    steps: [
      'Press the ticket icon at the top right, then New ticket. If something just failed, its reference is filled in for you.',
      'Describe what happened and what you expected. Refer to things in Silo by choosing them: never paste record values, emails or account numbers.',
      'Support replies in the ticket; you are told in your notifications. If support needs to look inside your organisation, they ask under Governance › Silo staff access, naming the ticket.',
    ],
  },
];
