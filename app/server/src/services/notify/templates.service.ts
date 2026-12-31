// The text of notify's emails. Plain text and HTML of the same words. The organisation's
// name is the only text that comes from a tenant; it is escaped in HTML and stripped of
// control characters everywhere. Links put the token in the fragment, so it reaches the
// web client and never a server log or a Referer header. Each link is one of the web client's
// fixed pages (a static export has no page per organisation), naming the organisation in the
// query.

import type { NOTIFICATION_KINDS } from '../../contracts/notify/notification.contract.ts';
import type { MailMessage } from './mailer.service.ts';

const escapeHtml = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const plain = (text: string, most = 200): string => text.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, most);
const when = (iso: string): string => `${new Date(iso).toISOString().slice(0, 16).replace('T', ' ')} UTC`;

export interface LinkTarget {
  baseUrl: string;
  organisation: { name: string; slug: string };
}

export function link(target: LinkTarget, path: 'reset-password' | 'accept-invitation', token: string): string {
  return `${target.baseUrl}/${path}/?organisation=${encodeURIComponent(target.organisation.slug)}#token=${encodeURIComponent(token)}`;
}

function message(to: string, subject: string, paragraphs: (string | { href: string })[]): MailMessage {
  const text = paragraphs.map((p) => (typeof p === 'string' ? p : p.href)).join('\n\n');
  const html = `<!doctype html><html><body style="font-family: sans-serif; line-height: 1.5">${paragraphs
    .map((p) => (typeof p === 'string' ? `<p>${escapeHtml(p)}</p>` : `<p><a href="${escapeHtml(p.href)}">${escapeHtml(p.href)}</a></p>`))
    .join('')}</body></html>`;
  return { to, subject, text, html };
}

export function passwordResetEmail(to: string, target: LinkTarget, token: string, expiresAt: string): MailMessage {
  const organisation = plain(target.organisation.name);
  return message(to, `Reset your Silo password for ${organisation}`, [
    `Someone asked to reset the password of your account at ${organisation} on Silo.`,
    `To choose a new password, open this link before ${when(expiresAt)}. It works once.`,
    { href: link(target, 'reset-password', token) },
    'If you did not ask for this, ignore this email: your password has not changed.',
  ]);
}

/** A self-serve sign-up's verification link (decision 2026-11-14): no organisation exists yet. */
export function signupEmail(to: string, baseUrl: string, organisationName: string, token: string, expiresAt: string): MailMessage {
  const organisation = plain(organisationName);
  return message(to, `Confirm your email to create ${organisation} on Silo`, [
    `Someone used this address to create ${organisation} on Silo.`,
    `To confirm it is yours and finish, open this link before ${when(expiresAt)}. It works once.`,
    { href: `${baseUrl}/sign-up/complete/#token=${encodeURIComponent(token)}` },
    'If you did not sign up, ignore this email: nothing is created until the link is opened.',
  ]);
}

/** ENG-771: the one who asked confirms their address, which sends the request to the person who approves it. */
export function signupRequestEmail(to: string, baseUrl: string, organisationName: string, token: string, expiresAt: string,
  approver: { name: string; email: string }): MailMessage {
  const organisation = plain(organisationName);
  const who = `${plain(approver.name)} (${plain(approver.email, 320)})`;
  return message(to, `Confirm your email to send ${organisation} on Silo to ${plain(approver.name)} for approval`, [
    `Someone used this address to ask ${who} to approve ${organisation} on Silo.`,
    `To confirm it is yours and send the request, open this link before ${when(expiresAt)}. It works once.`,
    { href: `${baseUrl}/sign-up/complete/#token=${encodeURIComponent(token)}` },
    'If you did not ask for this, ignore this email: nothing is sent until the link is opened.',
  ]);
}

/** ENG-771: the person who approves the purchase: the plan and its price are on the link's page, with Approve and Decline. */
export function signupApprovalEmail(to: string, baseUrl: string, organisationName: string, token: string, expiresAt: string,
  requester: { name: string; email: string }): MailMessage {
  const organisation = plain(organisationName);
  return message(to, `${plain(requester.name)} asks you to approve Silo for ${organisation}`, [
    `${plain(requester.name)} (${plain(requester.email, 320)}) asks you to approve a Silo plan for ${organisation}.`,
    `Open this link before ${when(expiresAt)} to see the plan and its price, then approve or decline it.`,
    { href: `${baseUrl}/sign-up/complete/#token=${encodeURIComponent(token)}` },
    'Nothing is created or charged unless you approve. If you were not expecting this, you can decline it or ignore this email.',
  ]);
}

/** ENG-771: the one who asked, told the approver declined it. */
export function signupDeclinedEmail(to: string, baseUrl: string, organisationName: string, approverName: string, reason: string | undefined): MailMessage {
  const organisation = plain(organisationName);
  return message(to, `${plain(approverName)} declined Silo for ${organisation}`, [
    `${plain(approverName)} declined your request to set up ${organisation} on Silo. Nothing was created or charged.`,
    ...(reason === undefined ? [] : [`Their reason: ${plain(reason, 2000)}`]),
    `You can start again at ${baseUrl}/sign-up/.`,
  ]);
}

export function invitationEmail(to: string, target: LinkTarget, token: string, expiresAt: string): MailMessage {
  const organisation = plain(target.organisation.name);
  return message(to, `You are invited to join ${organisation} on Silo`, [
    `You have been invited to join ${organisation} on Silo.`,
    `To accept, open this link before ${when(expiresAt)}. It works once.`,
    { href: link(target, 'accept-invitation', token) },
    'If you were not expecting this invitation, you can ignore this email.',
  ]);
}

/** What an item is about, in words: its email's subject and first line. Never a value. */
const ABOUT: Readonly<Record<(typeof NOTIFICATION_KINDS)[number], string>> = {
  cron_notify: 'A Cron has fired',
  cron_escalate: 'A Cron escalation needs your acknowledgement',
  approval_waiting: 'An approval is waiting for you',
  finding_new: 'There is a new finding',
  scenario_run_complete: 'A simulation run has finished',
  operator_access_waiting: 'A Silo operator access request is waiting for you',
  operator_access_emergency: 'A Silo operator has opened emergency access',
  action_completed: 'An Action has completed',
  action_event_dead_lettered: 'An Action event subscription has stopped delivering',
  object_view_layout_invalidated: 'An object view layout you made no longer fits the ontology',
  element_deprecated: 'Something you own uses a deprecated part of the ontology',
  element_retiring: 'Something you own uses a part of the ontology that retires in seven days',
  pipeline_run_failed: 'A scheduled run of a pipeline you own failed',
  use_case_question: 'The AI engineer has a question for you about a use case',
  support_replied: 'Silo support replied to your ticket',
  job_finished: 'Something you asked Silo to work on has finished',
  relationship_devalidated: 'A link something you own relies on no longer holds against the data',
  pipeline_updated: 'Silo updated a pipeline you own to join on a link it proved, within your limits',
  pipeline_update_waiting: 'A link Silo proved could improve a pipeline you own: the change waits for you',
  pipeline_update_blocked: 'A change a proven link suggested for a pipeline you own was stopped by its checks',
  pipeline_join_devalidated: 'A link a pipeline you own joins on no longer holds against the data',
  storage_allowance_reached: 'Your Data Silo storage is nearing or past its allowance',
  compute_allowance_reached: 'Your Data Silo compute is nearing or has used its allowance',
  data_silo_view_removed: 'A view you made in the Data Silo was removed, as you may no longer read a database it read',
  data_silo_stream_paused: 'A stream you made into the Data Silo paused: a batch could not be loaded',
  developer_budget_reached: 'Work done from code is nearing or has used a Developer Mode budget',
  developer_budget_yours: 'Work you do from code is nearing or has used a Developer Mode budget',
  standing_answer_used: 'Silo answered questions about links in a system connected later, under an answer you let stand',
  compliance_review: 'A regulatory requirement of what the AI engineer builds waits for you, as compliance officer',
  connection_access_requested: 'Someone asked that a connected system be given to more people: it waits for you',
  connection_access_decided: 'A super admin decided who may use a system you connected',
  connection_not_answering: 'A system you connected has stopped answering: what is built on it may be out of date',
};

/** A notification by email: what it is about and a link to it in the product, nothing more. */
export function notificationEmail(to: string, target: LinkTarget, kind: (typeof NOTIFICATION_KINDS)[number], notificationId: string): MailMessage {
  const organisation = plain(target.organisation.name);
  return message(to, `${ABOUT[kind]} in ${organisation}`, [
    `${ABOUT[kind]} in ${organisation} on Silo.`,
    'Open it in Silo to see the details:',
    { href: `${target.baseUrl}/notifications/?organisation=${encodeURIComponent(target.organisation.slug)}&id=${encodeURIComponent(notificationId)}` },
  ]);
}
