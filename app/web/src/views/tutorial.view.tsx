'use client';

// A page not set up yet (D341, D342): the page becomes its setup screen. Tommy preferred the
// "Nothing here yet" card to a panel of steps, and wanted it to take the whole page and guide the
// person to set the thing up, not leave them on an empty page: so over a faint outline of what
// the page will hold, a raised card says what the place is and lists the steps to its first
// thing, each done step ticked with where it stands, the next one highlighted with its button,
// the rest greyed. Everything else in the page's body (other cards, filters, searches, toolbars)
// is hidden while it shows (globals.css); its tabs and any form that makes the first thing stay
// (marked data-setup-keep). The steps are here, each from what its page does; the steps a page
// may need first (object types, a connected system, Siloes on, a Silo Agent) say live whether
// they are done.

import type { ReactNode } from 'react';
import { LinkButton } from '../components/button.component.tsx';
import { Icon, type IconName } from '../components/icon.component.tsx';
import { Ghost, type GhostShape } from '../components/states.component.tsx';
import { usePermit, useQuery } from '../data/query.data.ts';
import { useVocabulary } from '../hooks/vocabulary.hook.ts';
import { plural } from '../utils/format.util.ts';
import styles from './tutorial.view.module.css';

/** What a page may need before its first thing can exist. */
type Need = 'types' | 'connection' | 'siloes' | 'agent' | 'routing';

interface Step {
  icon: IconName;
  title: string;
  copy: string;
  /** Where to do it, when it is done elsewhere. */
  link?: { label: string; href: string };
}

interface Tutorial {
  need?: readonly Need[];
  steps: readonly Step[];
}

const NEW_SILO = { label: 'New Silo', href: '/siloes/overview/?new=1' };

/** Every page's way to its first thing. Two or three of its own steps; with its needs, four at most. */
export const TUTORIALS = {
  // Explorer
  'explorer.types': { need: ['connection'], steps: [
    { icon: 'sparkle', title: 'Derive the types', copy: 'Silo drafts types, their properties and links from what a connection holds; you confirm each.', link: { label: 'Make the model', href: '/ontology/derive/' } },
    { icon: 'ontology', title: 'Or define one yourself', copy: 'Name a type, its properties and the system each is read from, as a proposal.', link: { label: 'Open the model', href: '/ontology/model/' } },
  ] },
  'explorer.sets': { need: ['types'], steps: [
    { icon: 'filter', title: 'Narrow a type', copy: 'In Object types, filter a type down to the objects you want.', link: { label: 'Object types', href: '/explorer/types/' } },
    { icon: 'star', title: 'Save it as a set', copy: 'The set keeps the filters and is read again whenever it is opened, in views, apps and Crons.' },
  ] },
  'explorer.findings': { need: ['types'], steps: [
    { icon: 'eye', title: 'Configure detectors', copy: 'Choose what Silo looks for in your data.', link: { label: 'Detectors', href: '/ontology/detectors/' } },
    { icon: 'sparkle', title: 'Read its findings', copy: 'What a detector notices is ranked here by what matters, with what it references and why.' },
  ] },
  // Clones
  'clones.saved': { need: ['types'], steps: [
    { icon: 'clones', title: 'Arrange the canvas', copy: 'Your estate as a live picture, in the layout you choose.', link: { label: 'Canvas', href: '/clones/canvas/' } },
    { icon: 'star', title: 'Save the view', copy: 'Save, favourite or share it; saved views open from here.' },
  ] },
  'clones.estate': { need: ['connection'], steps: [
    { icon: 'object', title: 'Derive its types', copy: 'What a connection holds becomes object types the estate counts.', link: { label: 'From a system', href: '/ontology/derive/' } },
    { icon: 'clones', title: 'See the estate', copy: 'Every connected system, the types it feeds, the agents that reach it and its change streams, each with its health.' },
  ] },
  'clones.states': { need: ['types'], steps: [
    { icon: 'success', title: 'Propose a state rule', copy: 'How live values become states such as running, alarm or offline.' },
    { icon: 'check', title: 'Confirm it', copy: 'A rule applies once confirmed; say how old a value may be before it shows as stale.' },
  ] },
  'clones.spatial': { need: ['types'], steps: [
    { icon: 'upload', title: 'Register a plan or model', copy: 'A site plan or a 3D model for objects to be placed on.' },
    { icon: 'map', title: 'Place objects', copy: 'Place objects and anchors on it; the canvas draws them there as they change.', link: { label: 'Canvas', href: '/clones/canvas/' } },
  ] },
  // Studio
  'studio.apps': { need: ['types'], steps: [
    { icon: 'studio', title: 'Start an app', copy: 'From a template bound to your own types, or a blank page of widgets over object sets.' },
    { icon: 'share', title: 'Release and publish', copy: 'Have it reviewed and released, then publish it to the teams who use it.' },
  ] },
  'studio.layouts': { need: ['types'], steps: [
    { icon: 'panelRight', title: 'Design a layout', copy: 'For a type, starting from its generated layout.' },
    { icon: 'check', title: 'Have it approved', copy: 'Once approved it replaces the generated layout for everyone who opens that type.' },
  ] },
  'studio.pipelines': { need: ['connection'], steps: [
    { icon: 'edit', title: 'Build a pipeline', copy: 'Transform data, and preview it before it runs.' },
    { icon: 'clock', title: 'Schedule it', copy: 'Run it on a schedule; pause and resume it.' },
  ] },
  'studio.measurements': { need: ['types'], steps: [
    { icon: 'cube', title: 'Describe a part', copy: 'Its features, datums and tolerances.' },
    { icon: 'upload', title: 'Measure a scan', copy: 'See where the scan deviates from the design, and mating parts’ gaps and shims.' },
  ] },
  'studio.workbooks': { need: ['types'], steps: [
    { icon: 'table', title: 'Make a workbook', copy: 'Formulas over live ranges of your objects.' },
    { icon: 'share', title: 'Share it', copy: 'Share, copy and export it.' },
  ] },
  'studio.reports': { need: ['types'], steps: [
    { icon: 'document', title: 'Write a report', copy: 'What you write beside live blocks, so its figures stay current.' },
    { icon: 'share', title: 'Share it', copy: 'Share, copy and export it.' },
  ] },
  'studio.notebooks': { need: ['types'], steps: [
    { icon: 'play', title: 'Run cells', copy: 'Work through your data a cell at a time.' },
    { icon: 'ask', title: 'Ask and predict', copy: 'Ask questions inside a notebook, and predict with your models.' },
  ] },
  'studio.processes': { need: ['types', 'siloes'], steps: [
    { icon: 'clock', title: 'Keep the history', copy: 'A Capture Silo keeps the changes a process is mined from.', link: { label: 'Capture', href: '/siloes/capture/' } },
    { icon: 'branch', title: 'Analyse a process', copy: 'See how cases really flowed, from events or captured changes.' },
  ] },
  'studio.agents': { steps: [
    { icon: 'agent', title: 'Define an agent', copy: 'Its brief, and the tools it may use.' },
    { icon: 'ask', title: 'Ask it', copy: 'Talk to it from Ask; it sees only what the person asking may see.', link: { label: 'Ask', href: '/ask/threads/' } },
    { icon: 'share', title: 'Share it', copy: 'Share and copy it.' },
  ] },
  'studio.models': { need: ['types'], steps: [
    { icon: 'sparkle', title: 'Train a model', copy: 'It learns one property of your objects from the others.' },
    { icon: 'check', title: 'Publish a version', copy: 'Predict with it from notebooks and apps.' },
  ] },
  // Ask
  'ask.views': { steps: [
    { icon: 'ask', title: 'Ask a question', copy: 'In Ask, or build an analysis in Explore.', link: { label: 'Ask', href: '/ask/threads/' } },
    { icon: 'star', title: 'Save the answer', copy: 'A saved answer runs again each time it is opened.' },
    { icon: 'chart', title: 'Favourite it', copy: 'A favourited answer becomes a tile on your dashboard.' },
  ] },
  'ask.dashboard': { steps: [
    { icon: 'star', title: 'Save an answer', copy: 'From Ask or Explore.', link: { label: 'Saved answers', href: '/ask/views/' } },
    { icon: 'pin', title: 'Favourite it', copy: 'Each favourited answer appears here as a tile.' },
    { icon: 'chart', title: 'Arrange the tiles', copy: 'See every favourite at once, run again each time.' },
  ] },
  // Scenarios
  'scenarios.list': { need: ['types'], steps: [
    { icon: 'ontology', title: 'Map what depends on what', copy: 'Observed from history and stated by people.', link: { label: 'Dependency graph', href: '/scenarios/graph/' } },
    { icon: 'play', title: 'Run a scenario', copy: 'Once, or many times with chance, over those dependencies; compare runs.' },
  ] },
  'scenarios.branches': { need: ['types'], steps: [
    { icon: 'branch', title: 'Open a branch', copy: 'Stage Actions in it.' },
    { icon: 'scenarios', title: 'Compare it', copy: 'See their effects before anything runs; settle any clashes, then turn them into real proposals.' },
  ] },
  'scenarios.graph': { need: ['types'], steps: [
    { icon: 'sparkle', title: 'Find dependencies', copy: 'What depends on what, from the model and from history.' },
    { icon: 'check', title: 'Confirm them', copy: 'Propose, revise, confirm and retire dependencies.' },
  ] },
  'scenarios.leadTimes': { need: ['types', 'siloes'], steps: [
    { icon: 'clock', title: 'Keep the history', copy: 'Lead times are observed from the changes a Capture Silo keeps.', link: { label: 'Capture', href: '/siloes/capture/' } },
    { icon: 'chart', title: 'Read lead times', copy: 'How long things take, observed.' },
  ] },
  // Governance
  'governance.approvals': { need: ['routing'], steps: [
    { icon: 'play', title: 'A change is proposed', copy: 'An Action, a purge, a scan or a declassification that needs approval waits here.' },
    { icon: 'eye', title: 'Decide', copy: 'See exactly what would change and what it affects, then approve or reject.' },
  ] },
  'governance.changes': { steps: [
    { icon: 'play', title: 'Propose an Action', copy: 'On an object, from Explore.', link: { label: 'Object types', href: '/explorer/types/' } },
    { icon: 'check', title: 'It is approved and runs', copy: 'As your approval routing asks.' },
    { icon: 'undo', title: 'Read its receipt', copy: 'Every executed Action is listed here with its receipt; revert one if you must.' },
  ] },
  'governance.crons': { steps: [
    { icon: 'cron', title: 'Create a Cron', copy: 'What it watches, and when.' },
    { icon: 'bell', title: 'It notifies or acts', copy: 'On its schedule, as you set it.' },
    { icon: 'clock', title: 'Read its runs', copy: 'Its runs and escalations are listed here.' },
  ] },
  'governance.purposes': { steps: [
    { icon: 'document', title: 'Define purposes', copy: 'The purposes people may declare.', link: { label: 'Purposes', href: '/settings/purposes/' } },
    { icon: 'key', title: 'Declare a purpose', copy: 'To use data marked for it.' },
    { icon: 'check', title: 'It is approved', copy: 'Sessions are approved and ended here.' },
  ] },
  'governance.declassifications': { steps: [
    { icon: 'key', title: 'Name declassifiers', copy: 'Who may remove a marking.', link: { label: 'Declassifiers', href: '/settings/declassifiers/' } },
    { icon: 'shield', title: 'Request a declassification', copy: 'Removing a marking, as an approved change.' },
    { icon: 'undo', title: 'Review and revert', copy: 'Every declassification is listed here.' },
  ] },
  // Connect
  'connect.connections': { steps: [
    { icon: 'plug', title: 'Pick the system', copy: 'From the catalogue; or, if it is not there, give the address of its API documentation and Silo writes its connector.' },
    { icon: 'check', title: 'Sign in and test it', copy: 'Its page takes you through signing in, a test read and going live, one step at a time.' },
    { icon: 'object', title: 'Turn it into object types', copy: 'So people can find, query and ask about what it holds.', link: { label: 'Object types', href: '/ontology/derive/' } },
  ] },
  'connect.agents': { steps: [
    { icon: 'agent', title: 'Create an agent pool', copy: 'And an enrolment token for it.' },
    { icon: 'download', title: 'Enrol a Silo Agent', copy: 'Run it inside your network and enrol it with the token.' },
    { icon: 'plug', title: 'Connect through it', copy: 'Connections to systems on your network run through the pool.' },
  ] },
  'connect.builder': { steps: [
    { icon: 'document', title: 'Describe the system', copy: 'From its documentation or a description file; or write the connector yourself.' },
    { icon: 'play', title: 'Try it', copy: 'Read a little from the system and look at what comes back.' },
    { icon: 'check', title: 'Publish it', copy: 'Its tests run; then anyone may connect with it.' },
  ] },
  'connect.industrial': { need: ['agent'], steps: [
    { icon: 'building', title: 'Add an endpoint', copy: 'An OPC UA or MQTT plant system; verify it.' },
    { icon: 'shield', title: 'Declare writable points', copy: 'Their risk and test-safe values; actuation needs an allow-list entry, requested and decided.' },
  ] },
  'connect.oauthApps': { steps: [
    { icon: 'key', title: 'Make an app at the provider', copy: 'A connection\'s page shows the steps, written from the provider\'s own pages.' },
    { icon: 'check', title: 'Register it here', copy: 'Its client ID and secret; Silo signs in through it, and you can revoke it at any time.' },
  ] },
  'connect.webhooks': { steps: [
    { icon: 'send', title: 'Add a destination', copy: 'The address of the system to tell.' },
    { icon: 'play', title: 'Changes are sent', copy: 'Governed changes go to it as signed events.' },
    { icon: 'pause', title: 'Pause and resume', copy: 'At any time.' },
  ] },
  'studio.engineer': { steps: [
    { icon: 'sparkle', title: 'Say what to build or improve', copy: 'In your own words. You own the work and sign off each step.' },
    { icon: 'ask', title: 'Answer its questions', copy: 'It asks what it cannot work out from your systems.' },
    { icon: 'check', title: 'Accept what it proposes', copy: 'Actions, apps, checks and dashboards, each step in order. Nothing changes until someone accepts it.' },
  ] },
  'connect.discovery': { need: ['agent'], steps: [
    { icon: 'search', title: 'Authorise a scan', copy: 'Each scan is authorised and approved on its own.' },
    { icon: 'plug', title: 'Review what it found', copy: 'Turn a finding into a connection.' },
  ] },
  // Ontology
  'ontology.model': { need: ['connection'], steps: [
    { icon: 'sparkle', title: 'Derive the types', copy: 'Drafted from what a connection holds; you confirm each.', link: { label: 'From a system', href: '/ontology/derive/' } },
    { icon: 'branch', title: 'Or change it by hand', copy: 'Open a branch with Change the model, and propose what you add.' },
  ] },
  'ontology.actions': { need: ['types'], steps: [
    { icon: 'play', title: 'Propose an Action type', copy: 'A change people may propose to your systems.' },
    { icon: 'check', title: 'Publish it', copy: 'After a canary sample or a dry run, as it needs.' },
  ] },
  'ontology.clauses': { steps: [
    { icon: 'document', title: 'Keep standard clauses', copy: 'For each kind of document.' },
    { icon: 'eye', title: 'Compare contracts', copy: 'Clause by clause, word by word.' },
  ] },
  'ontology.detectors': { need: ['types'], steps: [
    { icon: 'eye', title: 'Configure detectors', copy: 'What Silo looks for.' },
    { icon: 'play', title: 'Run them', copy: 'Now, or as they are scheduled; findings appear in Explore.', link: { label: 'Findings', href: '/explorer/findings/' } },
  ] },
  'ontology.versions': { need: ['connection'], steps: [
    { icon: 'sparkle', title: 'Derive or define types', copy: 'From what a connection holds, or by hand.', link: { label: 'From a system', href: '/ontology/derive/' } },
    { icon: 'check', title: 'Publish the model', copy: 'Every published version is kept here; any can be read, or rolled back to.' },
  ] },
  'ontology.branches': { need: ['types'], steps: [
    { icon: 'branch', title: 'Open a branch', copy: 'Change the model in it.' },
    { icon: 'check', title: 'Propose it', copy: 'Someone else reviews it before it applies; bring it up to date or abandon it at any time.' },
  ] },
  'ontology.resolution': { need: ['connection'], steps: [
    { icon: 'link', title: 'Run resolution', copy: 'Which records in different systems are the same thing: confirm or reject pairs and splits.' },
    { icon: 'check', title: 'Declare field authorities', copy: 'Which system wins each field.' },
  ] },
  'ontology.derive': { need: ['connection'], steps: [
    { icon: 'sparkle', title: 'Profile its fields', copy: 'What a connection holds, field by field.' },
    { icon: 'check', title: 'Confirm the decisions', copy: 'The types, properties and links drafted from it.' },
  ] },
  'ontology.aliases': { need: ['connection'], steps: [
    { icon: 'sparkle', title: 'Profile it', copy: 'Its fields are listed once you look at them under Organisation model › From a system.', link: { label: 'From a system', href: '/ontology/derive/' } },
    { icon: 'edit', title: 'Name its fields', copy: 'Plain names for cryptic fields.' },
  ] },
  // Files
  'files.all': { steps: [
    { icon: 'upload', title: 'Upload a file', copy: 'Or open an export Silo made for you.' },
    { icon: 'folder', title: 'Organise it', copy: 'In folders.', link: { label: 'Folders', href: '/files/folders/' } },
    { icon: 'search', title: 'Search what files say', copy: 'And read their text.' },
  ] },
  'files.folders': { steps: [
    { icon: 'folder', title: 'Create a folder', copy: 'Name it as you like.' },
    { icon: 'files', title: 'Move files into it', copy: 'From All files.', link: { label: 'All files', href: '/files/all/' } },
  ] },
  'files.media': { need: ['types'], steps: [
    { icon: 'image', title: 'Make a media set', copy: 'Images, video, audio and documents.' },
    { icon: 'link', title: 'Link items to objects', copy: 'By hand, or by a link rule.' },
  ] },
  // Siloes
  'siloes.overview': { need: ['siloes'], steps: [
    { icon: 'plus', title: 'Make a Silo', copy: 'Capture, Import, Object Index or Series; the Warehouse on its own page.' },
    { icon: 'key', title: 'Say why and how long', copy: 'Each Silo has a stated purpose and a retention window.' },
    { icon: 'trash', title: 'Wipe it at any time', copy: 'Everything a Silo keeps can be purged, with a receipt.' },
  ] },
  'siloes.capture': { need: ['siloes'], steps: [
    { icon: 'clock', title: 'Make a Capture Silo', copy: 'For a stated purpose and how long it keeps.', link: NEW_SILO },
    { icon: 'check', title: 'Choose types and fields', copy: 'Their changes are kept from then on.' },
  ] },
  'siloes.index': { need: ['siloes'], steps: [
    { icon: 'search', title: 'Make an Object Index Silo', copy: 'A searchable copy, refreshed on a schedule.', link: NEW_SILO },
    { icon: 'check', title: 'Add types and properties', copy: 'Search reads the index for them.' },
  ] },
  'siloes.import': { need: ['siloes'], steps: [
    { icon: 'upload', title: 'Make an Import Silo', copy: 'For files and watched locations.', link: NEW_SILO },
    { icon: 'document', title: 'Publish a definition', copy: 'Each file is read by it.' },
    { icon: 'check', title: 'Confirm readings', copy: 'Anything read only near its label, or inferred, waits for a person.' },
  ] },
  'siloes.series': { need: ['siloes'], steps: [
    { icon: 'chart', title: 'Make a series Silo', copy: 'Points by time, with hourly and daily summaries.', link: NEW_SILO },
    { icon: 'send', title: 'Send points', copy: 'Read it back from a time-series property.' },
  ] },
  'siloes.warehouse': { need: ['siloes'], steps: [
    { icon: 'table', title: 'Create the Warehouse', copy: 'Your whole business as Silo maps it, kept in step, where you choose to keep it.' },
    { icon: 'key', title: 'Grant SQL access', copy: 'For analysis in the tools you already use.' },
  ] },
  'siloes.purges': { need: ['siloes'], steps: [
    { icon: 'eye', title: 'Preview a purge', copy: 'What would be removed.' },
    { icon: 'check', title: 'Request it', copy: 'Approved where your organisation asks; a receipt says what was removed.' },
  ] },
  'siloes.charges': { need: ['siloes'], steps: [
    { icon: 'siloes', title: 'Make a Silo', copy: 'It is charged for what it holds, reads and sends.', link: NEW_SILO },
    { icon: 'chart', title: 'Read its charges', copy: 'The provider’s cost, less what your plan includes, plus 10%.' },
  ] },
  // Settings
  'settings.sso': { steps: [
    { icon: 'lock', title: 'Add an identity provider', copy: 'Members then sign in through it.' },
    { icon: 'play', title: 'Turn it on', copy: 'No one signs in with it until it is on.' },
  ] },
  'settings.domains': { steps: [
    { icon: 'globe', title: 'Add a domain', copy: 'One your people’s email addresses use.' },
    { icon: 'check', title: 'Verify it', copy: 'Publish its TXT record, then verify it here.' },
  ] },
  'settings.markings': { steps: [
    { icon: 'shield', title: 'Make a marking', copy: 'For what only some may see.' },
    { icon: 'people', title: 'Clear people for it', copy: 'Only those cleared see what carries it.' },
    { icon: 'key', title: 'Name declassifiers', copy: 'Who may remove it.', link: { label: 'Declassifiers', href: '/settings/declassifiers/' } },
  ] },
  'settings.declassifiers': { steps: [
    { icon: 'shield', title: 'Have a marking', copy: 'What only some may see.', link: { label: 'Markings', href: '/settings/markings/' } },
    { icon: 'key', title: 'Name a declassifier', copy: 'Who may remove that marking, as an approved change.' },
  ] },
  'settings.fieldPolicies': { need: ['types'], steps: [
    { icon: 'eye', title: 'Choose a field', copy: 'A property of an object type.' },
    { icon: 'lock', title: 'Mask or withhold it', copy: 'For whoever may not see it in full.' },
  ] },
  'settings.purposes': { steps: [
    { icon: 'document', title: 'Define a purpose', copy: 'One people may declare to use data marked for it.' },
    { icon: 'key', title: 'People declare it', copy: 'Each session is approved and ended in Governance.', link: { label: 'Purpose sessions', href: '/governance/purposes/' } },
  ] },
  'settings.scopes': { steps: [
    { icon: 'ontology', title: 'Make a team', copy: 'A department, a site or a project group.' },
    { icon: 'people', title: 'Give roles in it', copy: 'What people may do, there.' },
  ] },
  'settings.principals': { steps: [
    { icon: 'agent', title: 'Make an automation', copy: 'An account for an API client or an integration, not a person.' },
    { icon: 'key', title: 'Give it roles', copy: 'It acts with those roles, and no more.' },
  ] },
  'settings.routing': { steps: [
    { icon: 'check', title: 'Add a routing policy', copy: 'Who approves which changes, beyond what each Action type says.' },
    { icon: 'play', title: 'Changes follow it', copy: 'Each waits in Approvals for those it names.', link: { label: 'Approvals', href: '/governance/approvals/' } },
  ] },
  'settings.exports': { steps: [
    { icon: 'download', title: 'Request an export', copy: 'Of your organisation’s data.' },
    { icon: 'clock', title: 'It is made in the background', copy: 'It appears here when it is ready.' },
  ] },
} satisfies Record<string, Tutorial>;

export type TutorialKey = keyof typeof TUTORIALS;

/** One line of the setup list. */
interface Row {
  icon: IconName;
  title: string;
  copy: string;
  /** Done: ticked, with where it stands. */
  done: boolean;
  state?: string | undefined;
  /** Its button, shown while it is the next step. */
  action?: ReactNode;
}

/** The steps a page may need first, each saying live whether it is done. */
function useNeeds(needs: readonly Need[], overrides: Partial<Record<Need, ReactNode>>): { steps: Row[]; done: boolean } {
  const { data: vocabulary } = useVocabulary();
  const canConnect = usePermit('listConnections').allowed;
  const canSiloes = usePermit('getSiloesSetting').allowed;
  const canAgents = usePermit('listAgentPools').allowed;
  const connections = useQuery('listConnections', needs.includes('connection') && canConnect === true ? { query: { limit: 500 } } : null, { staleMs: 60_000 });
  const siloes = useQuery('getSiloesSetting', needs.includes('siloes') && canSiloes === true ? {} : null, { staleMs: 60_000 });
  const pools = useQuery('listAgentPools', needs.includes('agent') && canAgents === true ? {} : null, { staleMs: 60_000 });
  const canRoute = usePermit('listApprovalPolicies').allowed;
  const routing = useQuery('listApprovalPolicies', needs.includes('routing') && canRoute === true ? {} : null, { staleMs: 60_000 });
  const steps: Row[] = [];
  let done = true;
  for (const need of needs) {
    if (need === 'types') {
      const n = vocabulary?.objectTypes.length;
      const ok = n !== undefined && n > 0;
      done &&= ok;
      steps.push({ icon: 'object', title: 'Have object types', copy: 'The kinds of thing your systems hold, which everything here is over.', done: ok,
        state: n === undefined ? 'Checking…' : ok ? `${plural(n, 'type')} you may see` : 'None yet',
        action: overrides.types ?? <LinkButton href="/explorer/types/" size="sm" variant="primary">Set up object types</LinkButton> });
    }
    if (need === 'connection') {
      const live = connections.data?.connections.filter((c) => c.status === 'active').length;
      const ok = live !== undefined && live > 0;
      done &&= ok;
      steps.push({ icon: 'plug', title: 'Connect a system', copy: 'The system this reads; Silo reads it where it is.', done: ok,
        state: canConnect === false ? 'Done by someone who may add connections' : live === undefined ? 'Checking…' : ok ? `${plural(live, 'connection')} live` : 'None live yet',
        action: canConnect === false ? undefined : overrides.connection ?? <LinkButton href="/connect/connections/?new=1" size="sm" variant="primary" icon="plus">Add a connection</LinkButton> });
    }
    if (need === 'siloes') {
      const ok = siloes.data?.enabled === true;
      done &&= ok;
      steps.push({ icon: 'siloes', title: 'Turn Siloes on', copy: 'What Silo keeps for you is kept in Siloes, only once they are on.', done: ok,
        state: canSiloes === false ? 'Done by an administrator' : siloes.data === undefined ? 'Checking…' : ok ? 'On' : 'Off',
        action: canSiloes === false ? undefined : overrides.siloes ?? <LinkButton href="/siloes/overview/" size="sm" variant="primary">Turn Siloes on</LinkButton> });
    }
    if (need === 'agent') {
      const live = pools.data?.pools.filter((p) => p.status === 'active').reduce((n, p) => n + p.agents.length, 0);
      const ok = live !== undefined && live > 0;
      done &&= ok;
      steps.push({ icon: 'agent', title: 'Enrol a Silo Agent', copy: 'Inside your network, for the systems Silo cannot reach from outside.', done: ok,
        state: canAgents === false ? 'Done by someone who manages agents' : live === undefined ? 'Checking…' : ok ? `${plural(live, 'agent')} enrolled` : 'None yet',
        action: canAgents === false ? undefined : overrides.agent ?? <LinkButton href="/connect/agents/" size="sm" variant="primary">Enrol an agent</LinkButton> });
    }
    if (need === 'routing') {
      // Walkthrough, 6 Dec 2026: the step stayed "next" after a policy was made.
      const live = routing.data?.policies.filter((p) => p.supersededAt === null).length;
      const ok = live !== undefined && live > 0;
      done &&= ok;
      // ENG-810: approval is never a default; what a person needs before anyone can approve, said where they set it up.
      steps.push({ icon: 'check', title: 'Choose who approves', copy: 'Give someone a role that approves changes (Settings, Roles: "Approve or reject a proposed change") and access to the systems they approve for; a routing policy then says who approves what.', done: ok,
        state: canRoute === false ? 'Done by someone who sets approval policies' : live === undefined ? 'Checking…' : ok ? `${plural(live, 'policy', 'policies')} in force` : 'None yet',
        action: canRoute === false ? undefined : overrides.routing ?? <LinkButton href="/settings/approval-routing/" size="sm" variant="primary" iconEnd="arrowRight">Approval routing</LinkButton> });
    }
  }
  return { steps, done };
}

/**
 * A page not set up yet: its setup screen, over a faint outline of what it will hold. `action` is
 * the page's own button, the next step's once what it needs first is done; `needAction` puts a
 * page's own control on one of those first steps (Siloes' "Turn Siloes on" on its own page).
 */
export function Tutorial({ of, icon, title, children, action, needAction = {}, ghost = 'table' }: {
  of: TutorialKey; icon?: IconName; title: string; children?: ReactNode; action?: ReactNode;
  needAction?: Partial<Record<Need, ReactNode>>; ghost?: GhostShape;
}) {
  const tutorial: Tutorial = TUTORIALS[of];
  const needs = useNeeds(tutorial.need ?? [], needAction);
  const own: Row[] = tutorial.steps.map((s, i) => ({
    icon: s.icon, title: s.title, copy: s.copy, done: false,
    action: i === 0 && action !== undefined ? action
      : s.link !== undefined ? <LinkButton href={s.link.href} size="sm" variant={i === 0 ? 'primary' : 'secondary'} iconEnd="arrowRight">{s.link.label}</LinkButton> : undefined,
  }));
  const rows = [...needs.steps, ...own];
  const next = rows.findIndex((r) => !r.done);
  return (
    <section className={styles.setup} aria-labelledby={`setup-${of.replace('.', '-')}`} data-grow="empty" data-setup="">
      <Ghost shape={ghost} />
      <div className={styles.card} data-empty-part="card">
        <span className={styles.icon} aria-hidden="true" data-empty-part="icon"><Icon name={icon ?? tutorial.steps[0]!.icon} size={22} /></span>
        <h2 id={`setup-${of.replace('.', '-')}`} className={styles.title} data-empty-part="title">{title}</h2>
        {children !== undefined ? <p className={styles.lead} data-empty-part="detail">{children}</p> : null}
        <h3 className={styles.label}>To set it up</h3>
        <ol className={styles.steps}>
          {rows.map((r, i) => {
            const state = r.done ? 'done' : i === next ? 'next' : 'later';
            return (
              <li key={r.title} className={styles.step} data-state={state}>
                <span className={styles.mark} aria-hidden="true">{r.done ? <Icon name="check" size={14} /> : i + 1}</span>
                <span className={styles.text}>
                  <span className={styles.name}>{r.title}{state === 'done' ? <span className="visually-hidden"> (done)</span> : state === 'next' ? <span className="visually-hidden"> (next)</span> : null}</span>
                  <span className={styles.copy}>{r.copy}</span>
                </span>
                <span className={styles.end}>
                  {r.done ? <span className={styles.state}>{r.state}</span>
                    : state === 'next' ? (r.action ?? (r.state !== undefined ? <span className={styles.state}>{r.state}</span> : null))
                      : r.state !== undefined && i < needs.steps.length ? <span className={styles.state}>{r.state}</span> : null}
                </span>
              </li>
            );
          })}
        </ol>
      </div>
    </section>
  );
}
