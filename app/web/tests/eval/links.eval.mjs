// ENG-838 (from the ENG-804 trial): the links Silo made between an organisation's systems against the true keys of the synthetic estate.
// node links.eval.mjs <orgId> [label]
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { DIR } from './paths.eval.mjs';
const [org, label = 'links'] = process.argv.slice(2);
export const TRUE_LINKS = `parts.preferred_supplier>suppliers parts.alt_supplier>suppliers purchase_orders.supplier_id>suppliers purchase_orders.part_no>parts
purchase_orders.deliver_to>sites purchase_orders.agreement_ref>supplier_agreements stock.part_no>parts stock.site_code>sites contracts.customer_id>customers
sales_orders.customer_id>customers sales_orders.product_no>products sales_orders.site_code>sites shipments.so_no>sales_orders supplier_agreements.supplier_id>suppliers
po_approvals.po_no>purchase_orders work_orders.so_no>sales_orders work_orders.product_no>products work_orders.site_code>sites job_materials.job_no>work_orders
job_materials.part_no>parts job_materials.po_no>purchase_orders schedule_changes.job_no>work_orders bom_lines.product_no>products bom_lines.part_no>parts
change_notices.product_no>products inspections.job_no>work_orders certificates.po_no>purchase_orders certificates.part_no>parts certificates.supplier_id>suppliers
nonconformances.job_no>work_orders nonconformances.part_no>parts nonconformances.supplier_id>suppliers supplier_approvals.supplier_id>suppliers returns.customer_id>customers
returns.so_no>sales_orders returns.product_no>products returns.job_no>work_orders assets.site_code>sites tickets.asset_tag>assets work_requests.asset_tag>assets
reports.site_code>sites contracts.acct_code>accounts orders.acct_code>accounts supplier_invoices.supplier_id>suppliers supplier_invoices.po_no>purchase_orders
goods_receipts.po_no>purchase_orders payments.supplier_id>suppliers payments.inv_id>supplier_invoices credit_notes.supplier_id>suppliers credit_notes.against_inv>supplier_invoices
supplier_statements.supplier_id>suppliers customer_invoices.customer_id>customers customer_invoices.so_no>sales_orders customer_invoices.milestone_id>milestones
projects.customer_id>customers milestones.project_no>projects milestones.depends_on>milestones milestones.supplier_po>purchase_orders timesheets.project_no>projects
timesheets.person_id>staff cost_lines.project_no>projects cost_lines.supplier_id>suppliers project_documents.project_no>projects staff.site_code>sites
qualifications.person_id>staff shifts.person_id>staff shifts.site_code>sites assignments.person_id>staff assignments.job_no>work_orders cases.customer_id>customers
cases.so_no>sales_orders commitments.customer_id>customers commitments.so_no>sales_orders customer_sites.customer_id>customers onboarding.customer_id>customers
evidence.control_id>controls audit_findings.control_id>controls audit_actions.finding_id>audit_findings audit_actions.evidence_id>evidence auditor_requests.control_id>controls`.split(/\s+/);
// Each live route, by the field holding the key; the truth names one target for each holding field.
const sql = `select distinct r.source_object||'.'||r.foreign_key_field
  from ontology.link_type_routes r join ontology.link_types l on l.id = r.link_type_id
 where r.organisation_id = '${org}' and r.removed_at is null and l.status = 'active'`;
const holders = execFileSync('docker', ['exec', 'server-db-1', 'psql', '-U', 'postgres', '-d', `silo_try_${new URL(process.env.SILO_ORIGIN ?? 'http://localhost:4100').port || '4000'}_cell`, '-Atc', sql], { encoding: 'utf8' }).trim().split('\n').filter(Boolean);
const byHolder = new Map(TRUE_LINKS.map((t) => [t.split('>')[0], t]));
const made = holders.map((h) => byHolder.get(h) ?? `${h}>?`);
const truth = new Set(TRUE_LINKS);
const right = made.filter((m) => truth.has(m)); const wrong = made.filter((m) => !truth.has(m)); const missed = TRUE_LINKS.filter((t) => !made.includes(t));
const out = { at: new Date().toISOString(), trueLinks: TRUE_LINKS.length, made: made.length, right: right.length, wrong, missed };
writeFileSync(`${DIR}/${label}.json`, JSON.stringify(out, null, 1));
console.log(`${label}: ${right.length} of ${TRUE_LINKS.length} true links made, ${wrong.length} wrong, ${missed.length} missed`);
if (wrong.length) console.log('wrong:', wrong.join(' '));
console.log('missed:', missed.join(' '));
