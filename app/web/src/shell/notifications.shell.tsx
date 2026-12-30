'use client';

// The notifications panel (spec 33.2): newest first, unread marked in words as well as weight,
// each saying what happened and linking to where it is dealt with. Opening one marks it read;
// an escalation that asks for acknowledgement is acknowledged here. A notification carries
// references only, never values: its text is the client's, from its kind.

import Link from 'next/link';
import type { Output } from '../api/client.api.ts';
import { Button } from '../components/button.component.tsx';
import { Icon, type IconName } from '../components/icon.component.tsx';
import { PagesView } from '../components/query.component.tsx';
import { EmptyState, ErrorMessage } from '../components/states.component.tsx';
import { TabPanel, Tabs, type TabDef } from '../components/tabs.component.tsx';
import { Time } from '../components/time.component.tsx';
import { useData, useMutation, usePages, useQuery } from '../data/query.data.ts';
import { jobOutcome, jobPlace, jobState, jobWhat } from './jobs.shell.tsx';
import { hrefWith } from '../utils/href.util.ts';
import { useStored } from '../hooks/storage.hook.ts';
import { useWorkspace } from './context.shell.tsx';
import styles from './notifications.shell.module.css';
import { useAction } from '../hooks/action.hook.ts';

type Notification = Output<'listNotifications'>['notifications'][number];

/** A finished background job, said as what it was (the notice alone says only that something finished: UI polish, 8 Dec 2026). */
export const FINISHED: Record<string, string> = {
  ask_turn: 'Silo answered your question', ask_checks: 'Silo finished checking your kept answers',
  app_draft: 'Silo finished drafting an app', skill_draft: 'Silo finished writing a skill', work_run: 'Silo finished working out your work',
  connector_draft: 'Silo finished writing a connector', connector_build: 'Silo finished building a connection',
  // D428: told once a list, when the last of its work ends.
  connector_batch: 'Silo has done what it can with the systems you listed', connector_batch_item: 'Silo has done what it can with the systems you listed',
  connector_batch_test: 'Silo has done what it can with the systems you listed',
  connector_probe: 'Silo finished reading and testing a new connection', connector_rebuild: 'Silo finished reading a connection again',
  connector_carry_on: 'Silo finished a connection whose tests passed', connector_recheck: 'Silo finished re-checking a connection',
  connector_sign_in_repair: 'Silo looked into a refused sign-in: see what to do next',
  connector_heal_apply: 'Silo finished testing and applying a repair', conformance_run: 'Silo finished testing a connection',
  schema_inference: 'Silo finished working out what a test connection holds', text_findings: 'Silo finished reading what a system\u2019s text holds',
  text_finding_keep: 'Silo kept a table found in a system\u2019s text', ml_training: 'Silo finished training a model',
  function_eval_run: 'Silo finished checking an AI function', media_sync_run: 'Silo finished a media sync',
  spatial_plan_register: 'Silo finished preparing a site plan', asset_model_register: 'Silo finished preparing a 3D model',
  export_render: 'Your export is in Files', simulation_run: 'A scenario run finished',
  recognition_scan: 'Silo\u2019s scan finished', recognition_associations: 'Silo finished working out which findings occur together',
};

/** What a notification says, where it is dealt with, and its icon. */
export function describe(n: Notification): { text: string; href: string; icon: IconName } {
  switch (n.kind) {
    case 'cron_notify': return { text: 'A Cron you own sent you its result', href: hrefWith('/governance/crons/', { runAction: n.automationRunActionId }), icon: 'cron' };
    case 'cron_escalate': return { text: 'A Cron escalated to you and asks for acknowledgement', href: hrefWith('/governance/crons/', { runAction: n.automationRunActionId }), icon: 'warning' };
    case 'approval_waiting': return { text: 'An approval is waiting for you', href: hrefWith('/governance/approvals/', { chain: n.approvalChainId }), icon: 'check' };
    case 'finding_new': return { text: 'A new finding on objects you follow', href: hrefWith('/explorer/findings/', { finding: n.findingId }), icon: 'sparkle' };
    case 'scenario_run_complete': return { text: 'A scenario run finished', href: hrefWith('/scenarios/list/', { run: n.simulationRunId }), icon: 'scenarios' };
    case 'operator_access_waiting': return { text: 'Silo staff ask to access your organisation', href: hrefWith('/governance/staff/', { session: n.operatorAccessSessionId }), icon: 'lock' };
    case 'operator_access_emergency': return { text: 'Silo staff used emergency access to your organisation', href: hrefWith('/governance/staff/', { session: n.operatorAccessSessionId }), icon: 'warning' };
    case 'action_completed': return { text: 'An Action you started finished', href: hrefWith('/governance/changes/', { receipt: n.receiptId }), icon: 'success' };
    case 'action_event_dead_lettered': return { text: 'An Action event could not be delivered', href: hrefWith('/connect/webhooks/', { subscription: n.actionEventSubscriptionId }), icon: 'error' };
    case 'object_view_layout_invalidated': return { text: 'An object view layout needs review', href: hrefWith('/studio/layouts/', { layout: n.objectViewLayoutId }), icon: 'panelRight' };
    case 'element_deprecated': return { text: 'Something in the organisation model you rely on is deprecated', href: hrefWith('/ontology/model/', { element: n.ontologyElementId }), icon: 'ontology' };
    case 'relationship_devalidated': return { text: 'A link something you own relies on no longer holds against the data', href: '/ontology/understanding/', icon: 'ontology' };
    case 'element_retiring': return { text: 'Something in the organisation model you rely on is being retired', href: hrefWith('/ontology/model/', { element: n.ontologyElementId }), icon: 'ontology' };
    case 'pipeline_run_failed': return { text: 'A scheduled run of a pipeline you own failed', href: hrefWith('/studio/pipelines/', { run: n.pipelineRunId }), icon: 'error' };
    // C.H.A.O.S stage 10 (D442): an update a proven link brought to a pipeline you own, or a join whose link stopped holding.
    case 'pipeline_updated': return { text: 'Silo updated a pipeline you own to join on a link it proved, within your limits', href: hrefWith('/studio/pipelines/', { update: n.pipelineUpdateId }), icon: 'success' };
    case 'pipeline_update_waiting': return { text: 'A link Silo proved could improve a pipeline you own: the change waits for you', href: hrefWith('/studio/pipelines/', { update: n.pipelineUpdateId }), icon: 'arrowRight' };
    case 'pipeline_update_blocked': return { text: 'A change a proven link suggested for a pipeline you own was stopped by its checks', href: hrefWith('/studio/pipelines/', { update: n.pipelineUpdateId }), icon: 'warning' };
    case 'pipeline_join_devalidated': return { text: 'A link a pipeline you own joins on no longer holds against the data', href: hrefWith('/studio/pipelines/', { joinLink: n.pipelineJoinLinkId }), icon: 'warning' };
    // ENG-682: the Data Silo's storage reached 80% or 100% of the allowance on the contract.
    case 'storage_allowance_reached': return { text: 'Your Data Silo storage is nearing or past its allowance', href: '/settings/billing/', icon: 'warning' };
    // ENG-692 (D-16): its compute reached 80% or 100% of the allowance; at 100% new statements and loads stop until it is raised.
    case 'compute_allowance_reached': return { text: 'Your Data Silo compute is nearing or has used its allowance', href: '/settings/billing/', icon: 'warning' };
    case 'developer_budget_reached': return { text: 'Work done from code is nearing or has used a Developer Mode budget', href: '/settings/developer-mode/', icon: 'warning' };
    case 'developer_budget_yours': return { text: 'Work you do from code is nearing or has used a Developer Mode budget', href: '/developer/usage/', icon: 'warning' };
    case 'standing_answer_used': return { text: 'Silo answered questions about links in a system connected later, under an answer you let stand', href: '/ontology/understanding/', icon: 'ontology' };
    // ENG-701 (D-17): a view they made over another database, removed as they may no longer read it.
    case 'data_silo_view_removed': return { text: 'A view you made in the Data Silo was removed, as you may no longer read a database it read', href: '/siloes/data-silo/', icon: 'warning' };
    case 'data_silo_stream_paused': return { text: 'A stream you made into the Data Silo paused: a batch could not be loaded', href: '/siloes/data-silo/', icon: 'warning' };
    case 'support_replied': return { text: 'Silo support replied to your ticket', href: hrefWith('/support/', { ticket: n.supportTicketId }), icon: 'ticket' };
    case 'use_case_question': return { text: 'The AI engineer has a question for you about a use case', href: hrefWith('/studio/engineer/', { question: n.useCaseQuestionId }), icon: 'sparkle' };
    // ENG-763: a regulatory requirement waits on them as compliance officer: the AI engineer's page lists what waits on them.
    case 'compliance_review': return { text: 'A regulatory requirement of what the AI engineer builds waits for you, as compliance officer', href: hrefWith('/studio/engineer/', { review: n.fdeEscalationId }), icon: 'shield' };
    // ENG-775: a connected system someone asked be given to more people waits for a super admin; and the asker is told the answer.
    case 'connection_access_requested': return { text: 'Someone asked that a connected system be given to more people: it waits for you', href: '/governance/approvals/', icon: 'connect' };
    case 'connection_access_decided': return { text: 'A super admin decided who may use a system you connected', href: '/governance/approvals/?view=asked', icon: 'connect' };
    // ENG-818: a system they own stopped answering: Connections says which, since when, and what is built on it.
    case 'connection_not_answering': return { text: 'A system you connected has stopped answering: what is built on it may be out of date', href: '/connect/connections/', icon: 'warning' };
    // Background work (4 Dec 2026): it opens where the result is.
    // 8 Dec 2026: what finished, by the job's kind, whatever the notice's age.
    case 'job_finished': return { text: (n.jobKind == null ? undefined : FINISHED[n.jobKind]) ?? 'Something you asked Silo to work on has finished', href: hrefWith('/notifications/', { job: n.backgroundJobId }), icon: 'success' };
  }
}

/** describe, with a finished job said as what it was and opened where its result is, where the person's recent jobs say. */
export function useDescribe(): (n: Notification) => { text: string; href: string; icon: IconName } {
  const jobs = useQuery('listMyBackgroundJobs', {}, { staleMs: 60_000, refreshMs: 120_000 });
  return (n) => {
    const said = describe(n);
    if (n.kind !== 'job_finished') return said;
    const job = jobs.data?.jobs.find((j) => j.id === n.backgroundJobId);
    if (job === undefined) return said;
    // ENG-767: how it turned out: tests that did not pass, a list with systems that need the person, work that stopped.
    const o = jobOutcome(job);
    const href = jobPlace(job) ?? said.href;
    if (o?.outcome === 'failed') return { text: `${jobWhat(job)}: ${o.said ?? jobState(job)}`, href, icon: 'warning' };
    if (o?.outcome === 'needs_you') return { text: `${jobWhat(job)}: ${o.said}`, href, icon: 'warning' };
    return { text: FINISHED[job.kind] ?? said.text, href, icon: said.icon };
  };
}

const TABS: TabDef<'unread' | 'all'>[] = [{ id: 'unread', label: 'Unread' }, { id: 'all', label: 'All' }];

export function NotificationsPanel({ page = false }: { page?: boolean } = {}) {
  const workspace = useWorkspace();
  const { cache } = useData();
  const [tab, setTab] = useStored<'unread' | 'all'>('silo.notifications.tab', 'unread');
  const pages = usePages('listNotifications', (cursor) => ({ query: { limit: 30, ...(tab === 'unread' ? { unread: 'true' } : {}), ...(cursor === undefined ? {} : { cursor }) } }),
    (page) => page.nextCursor, [tab]);
  const markRead = useMutation('markNotificationRead');
  const said = useDescribe();
  const acknowledge = useAction('acknowledgeNotification', { failures: 'toast', said: 'Acknowledged' });

  const open = (n: Notification) => {
    workspace.closePanel();
    if (n.readAt === null) {
      void markRead.run({ params: { notificationId: n.id } }).then(() => cache.invalidate((name) => name === 'listNotifications'));
    }
  };

  return (
    <div className={page ? styles.page : styles.panel} data-grow={page ? 'panel' : undefined}>
      {page ? null : (
        <div className={styles.head}>
          <h2 className={styles.title}>Notifications</h2>
          <span className={styles.links}>
            <Link href="/notifications/" className={styles.settings} onClick={() => workspace.closePanel()}>All</Link>
            <Link href="/account/devices/" className={styles.settings} onClick={() => workspace.closePanel()}>Where they go</Link>
          </span>
        </div>
      )}
      <Tabs label="Notifications" tabs={TABS} current={tab} onChange={setTab} group="notifications-" />
      <TabPanel id={tab} group="notifications-">
        {acknowledge.error !== undefined ? <ErrorMessage error={acknowledge.error} /> : null}
        <div className={styles.list} data-grow-host="">
          <PagesView pages={pages} what="Notifications" isEmpty={(p) => p.every((page) => page.notifications.length === 0)}
            empty={<EmptyState icon="bell" ghost="list" title={tab === 'unread' ? 'You are up to date' : 'Nothing yet'}>Silo tells you here when something needs you.</EmptyState>}>
            {(list) => (
              <ul className={styles.items}>
                {list.flatMap((page) => page.notifications).map((n) => {
                  const { text, href, icon } = said(n);
                  const due = n.acknowledgeDueAt !== null && n.acknowledgedAt === null;
                  return (
                    <li key={n.id} className={[styles.item, n.readAt === null ? styles.unread : ''].join(' ')}>
                      <Icon name={icon} size={16} className={styles.icon} />
                      <div className={styles.body}>
                        <Link href={href as never} className={styles.link} onClick={() => open(n)}>
                          {n.readAt === null ? <span className="visually-hidden">Unread: </span> : null}
                          {text}
                        </Link>
                        <span className={styles.when}><Time value={n.createdAt} />{due ? <> · acknowledge by <Time value={n.acknowledgeDueAt} /></> : null}</span>
                        {due ? (
                          <div>
                            <Button size="sm" pending={acknowledge.pending} blocked={acknowledge.blocked}
                              onClick={() => void acknowledge.run({ params: { notificationId: n.id } })}>Acknowledge</Button>
                          </div>
                        ) : null}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </PagesView>
        </div>
      </TabPanel>
    </div>
  );
}
