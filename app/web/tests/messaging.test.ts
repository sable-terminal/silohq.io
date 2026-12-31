// Every action says how it went (D373). A write a person starts (useMutation, or useAction,
// which says its outcome for it) shows its failure where it happened, in a confirm or share
// dialog (which show theirs), or as a message (useAction failures: 'toast'); and says it worked,
// navigates to what it made, shows its result in the page (its data), or is listed below as
// changing what is already in front of the person, with why. A new action that does none of
// these fails here, naming its file, so none is added without messaging.

import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';

const SRC = path.join(import.meta.dirname, '..', 'src');

/** Writes that are background bookkeeping, nothing the person started: no message either way. */
const BACKGROUND = new Set(['recordWorkspaceInteraction', 'markNotificationRead', 'updatePreferences', 'markHomeSeen']);

/**
 * Actions whose success is what the person sees change in front of them, so a message would only
 * repeat it: file and variable, and what they see.
 */
const IN_PLACE: Readonly<Record<string, string>> = {
  'shell/ask.shell.tsx create': 'the new thread opens with the question in it',
  'shell/context.shell.tsx signOutCall': 'the person is signed out of this browser whatever the cell answers, and the sign-in page replaces the app',
  'shell/context.shell.tsx singleLogout': 'the person is signed out of this browser whatever the cell answers, then sent to the provider\'s sign-out',
  'shell/shortcutRail.shell.tsx update': 'the shortcut is renamed or moved in the rail',
  'views/account/profile.view.tsx change': 'the form says the password was changed',
  'views/account/security.view.tsx startKey': 'the browser asks for the security key next',
  'views/ask/dashboard.view.tsx move': 'the tile moves',
  'views/ask/thread.view.tsx keep': 'the change proposed is listed above the form, with how it stands (WS3)',
  // Proposing from a person's own model: one dialog runs whichever of the four it is, then says it was proposed.
  'views/account/sharing.view.tsx metric': 'the dialog says it was proposed to the organisation, then closes',
  'views/account/sharing.view.tsx calculation': 'the dialog says it was proposed to the organisation, then closes',
  'views/account/sharing.view.tsx name': 'the dialog says it was proposed to the organisation, then closes',
  'views/account/sharing.view.tsx set': 'the dialog says it was proposed to the organisation, then closes',
  'views/ask/shared.view.tsx run': 'the answer, worked out for the person, appears in place, or why it could not be',
  'views/ask/artifact.view.tsx edit': 'the new version shows in the pane, and its status line says it was saved and as which version',
  'views/ask/thread.view.tsx make': 'the analysis opens',
  'views/ask/workspaceBoard.view.tsx make': 'the answer opens in its editor, or its export says how it went (ENG-860)',
  'views/ask/thread.view.tsx ask': 'the answer appears in the thread',
  'views/ask/threads.view.tsx rename': 'the thread\'s name changes',
  'views/ontology/metrics.view.tsx branch': 'part of defining a metric, which says its own outcome: defined, or proposed',
  'views/ontology/metrics.view.tsx put': 'part of defining a metric, which says its own outcome: defined, or proposed',
  'views/developer/developer.view.tsx create': 'the credential or application\'s secret opens to be copied, once, and the page says it was made',
  'views/explorer/analysis.view.tsx runIt': 'each step\'s outcome appears',
  'views/explorer/findings.view.tsx designate': 'the designation appears in the list',
  'views/explorer/object.view.tsx add': 'the button becomes Favourited',
  'views/explorer/object.view.tsx remove': 'the button goes back to Favourite',
  'views/explorer/types.view.tsx follow': 'the button becomes Following',
  'views/explorer/types.view.tsx unfollow': 'the button goes back to Follow',
  'views/files/mediaSyncs.view.tsx open': 'the item opens in the viewer',
  'views/siloes/import.view.tsx draft': 'the drafted definition opens for the person to check',
  'views/siloes/dataSilo.view.tsx cancel': 'the button says Cancelling…, then the statement\'s outcome below says Cancelled (or how it ended, if it finished first)',
  'views/siloes/dataSiloLoad.view.tsx preview': 'the file\'s columns and first rows show in the dialog, each column ready to map',
  'views/siloes/dataSiloStream.view.tsx topics': 'the connection\'s topics show in the dialog, the only one read at once',
  'views/siloes/dataSiloStream.view.tsx sample': 'the topic\'s messages, partitions and latest records show in the dialog, each field ready to map',
  'views/siloes/dataSiloLoad.view.tsx cancel': 'the load\'s outcome above says Cancelled: nothing reached the table (or how it ended, if it finished first)',
  'views/siloes/dataSiloExport.view.tsx cancel': 'the export\'s state in the list becomes Cancelled, and the dialog says nothing was kept',
  'views/siloes/store.view.tsx check': 'each store is checked step by step in place, each step and the whole saying whether it held (D326)',
  'views/studio/embeds.view.tsx create': 'the new branch is chosen in the widget',
  'views/studio/embeds.view.tsx begin': 'the thread opens in the widget',
  'views/studio/measurements.view.tsx source': 'the output shows the Silo source it writes to',
  'views/studio/measurements.view.tsx view': 'the deviations are drawn',
  'views/studio/notebooks.view.tsx asking': 'the answer appears in the cell',
  'views/studio/pipelines.view.tsx source': 'the output shows the Silo source it writes to',
  'views/studio/widgets.view.tsx make': 'the analysis opens',
};

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const at = path.join(dir, name);
    return statSync(at).isDirectory() ? files(at) : at.endsWith('.tsx') ? [at] : [];
  });
}

interface Finding { at: string; route: string; missing: string[] }

function audit(): Finding[] {
  const found: Finding[] = [];
  for (const file of files(SRC)) {
    const s = readFileSync(file, 'utf8');
    const rel = path.relative(SRC, file);
    for (const m of s.matchAll(/const (\w+) = use(Mutation|Action)\('(\w+)'/g)) {
      const [, name, hook, route] = m as unknown as [string, string, string, string];
      if (BACKGROUND.has(route)) continue;
      const runs = [...s.matchAll(new RegExp(`\\b${name}\\.run\\(`, 'g'))].map((r) => r.index);
      if (runs.length === 0) continue;
      const declared = s.slice(m.index, m.index + 400).split('\n').slice(0, 3).join('\n');
      let shown = new RegExp(`\\b${name}\\.error\\b`).test(s) || (hook === 'Action' && /failures: 'toast'/.test(declared));
      let said = new RegExp(`\\b${name}\\.data\\b`).test(s) || (hook === 'Action' && /said:/.test(declared));
      for (const at of runs) {
        const before = s.slice(Math.max(0, at - 400), at);
        const prop = Math.max(before.lastIndexOf('onConfirm='), before.lastIndexOf('onShare='), before.lastIndexOf('onRevoke='));
        // In a confirm or share dialog: it shows the failure, and says what was done (ShareDialog; ConfirmDialog's done, or the action's own message).
        if (prop >= 0 && !before.slice(prop).includes('<')) {
          shown = true;
          said = true;
        }
        if (/\bsay\(|router\.(push|replace)|\bset\(\{|setRun\(|opened\(|goToSignIn|window\.location|on(Done|Created|Saved|Added|Archived|Removed|Staged|Bought|Work)\(/.test(s.slice(at, at + 700))) said = true;
      }
      if (IN_PLACE[`${rel} ${name}`] !== undefined) {
        said = true;
        if (/^shell\/context\.shell\.tsx (signOutCall|singleLogout)$/.test(`${rel} ${name}`)) shown = true;
      }
      const missing = [...(shown ? [] : ['its failure']), ...(said ? [] : ['that it worked'])];
      if (missing.length > 0) found.push({ at: `${rel} ${name}`, route, missing });
    }
  }
  return found;
}

describe('every action says how it went (D373)', () => {
  test('each shows its failure and says it worked, or is listed as changing what the person already sees', () => {
    const found = audit();
    assert.deepEqual(found.map((f) => `${f.at} (${f.route}): says nothing of ${f.missing.join(' or ')}`), []);
  });

  test('every listed exception still names an action that exists', () => {
    const all = files(SRC).flatMap((file) => {
      const s = readFileSync(file, 'utf8');
      return [...s.matchAll(/const (\w+) = use(?:Mutation|Action)\('/g)].map((m) => `${path.relative(SRC, file)} ${m[1]}`);
    });
    assert.deepEqual(Object.keys(IN_PLACE).filter((k) => !all.includes(k)), []);
  });
});
