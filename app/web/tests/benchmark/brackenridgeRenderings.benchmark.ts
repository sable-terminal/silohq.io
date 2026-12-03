// The second company's systems (D417), in two renderings of the same business (brackenridgeCompany.benchmark.ts), as
// Harrowgate's are (renderings.benchmark.ts):
//
//   clean:  modern databases: readable names, dates typed as dates, primary keys and the foreign keys inside each system.
//   legacy: older ones: abbreviated upper-case names, dates held as YYYYMMDD text (an open job's completion as zeros),
//           Y/N flags, status, type, severity and category codes (a severity 1, 2 or 3), names in capitals; primary keys
//           only, no foreign or unique keys declared.
//
// Three systems in each: finance (suppliers, items, orders, goods received, contractor jobs), assets (sites, plant, work
// orders, goods-in inspections, defect notices) and customers (accounts, premises, the register of meter batches, meters,
// complaints). Keys shared between systems are the same codes in both, as integrated systems keep them.

import type { Water } from './brackenridgeCompany.benchmark.ts';
import { understandingOf, yn, yyyymmdd, type Place, type Ref, type Rendering, type RenderingName, type Table } from './renderings.benchmark.ts';
import { fieldName as f } from './renderings.benchmark.ts';

export function renderBrackenridge(company: Water, name: RenderingName): Rendering {
  return name === 'clean' ? clean(company) : legacy(company);
}

const kindOf = (code: string, c: Water) => c.suppliers.find((s) => s.code === code)!;

// ----------------------------------------------------------------------------------------------------------------- clean

function clean(c: Water): Rendering {
  const tables: Table[] = [
    {
      system: 'finance', table: 'suppliers', key: 'supplier_code',
      columns: [['supplier_code', 'string'], ['name', 'string'], ['supplier_type', 'string'], ['country', 'string'], ['city', 'string'], ['contact_email', 'string']],
      rows: c.suppliers.map((s) => ({ supplier_code: s.code, name: s.name, supplier_type: s.kind, country: s.country, city: s.city, contact_email: s.email })),
    },
    {
      system: 'finance', table: 'items', key: 'item_code', declares: [['supplier_code', 'suppliers', 'supplier_code']],
      columns: [['item_code', 'string'], ['description', 'string'], ['category', 'string'], ['unit_of_measure', 'string'], ['supplier_code', 'string'], ['list_price', 'number'], ['currency', 'string']],
      rows: c.items.map((i) => ({ item_code: i.code, description: i.name, category: i.category, unit_of_measure: i.uom, supplier_code: i.supplier, list_price: i.basePrice, currency: 'GBP' })),
    },
    {
      system: 'finance', table: 'purchase_orders', key: 'po_number', declares: [['supplier_code', 'suppliers', 'supplier_code'], ['item_code', 'items', 'item_code']],
      columns: [['po_number', 'string'], ['supplier_code', 'string'], ['item_code', 'string'], ['quantity', 'integer'], ['unit_price', 'number'], ['currency', 'string'], ['order_value', 'number'], ['ordered_on', 'date'], ['promised_on', 'date'], ['status', 'string']],
      rows: c.purchaseOrders.map((p) => ({
        po_number: p.po, supplier_code: p.supplier, item_code: p.item, quantity: p.quantity, unit_price: p.unitPrice, currency: 'GBP', order_value: p.orderValue,
        ordered_on: p.orderedOn, promised_on: p.promisedOn, status: p.open ? 'open' : 'received',
      })),
    },
    {
      system: 'finance', table: 'goods_receipts', key: 'receipt_number', unique: ['lot_number'],
      declares: [['po_number', 'purchase_orders', 'po_number'], ['supplier_code', 'suppliers', 'supplier_code'], ['item_code', 'items', 'item_code']],
      columns: [['receipt_number', 'string'], ['po_number', 'string'], ['supplier_code', 'string'], ['item_code', 'string'], ['lot_number', 'string'], ['quantity_received', 'integer'], ['unit_price', 'number'], ['currency', 'string'], ['receipt_value', 'number'], ['promised_on', 'date'], ['received_on', 'date']],
      rows: c.receipts.map((x) => ({
        receipt_number: x.id, po_number: x.po, supplier_code: x.supplier, item_code: x.item, lot_number: x.lot, quantity_received: x.quantity, unit_price: x.unitPrice,
        currency: 'GBP', receipt_value: x.value, promised_on: x.promisedOn, received_on: x.receivedOn,
      })),
    },
    {
      system: 'finance', table: 'contractor_jobs', key: 'job_number', declares: [['contractor_code', 'suppliers', 'supplier_code']],
      columns: [['job_number', 'string'], ['contractor_code', 'string'], ['work_order_number', 'string'], ['raised_on', 'date'], ['target_date', 'date'], ['completed_on', 'date'], ['job_cost', 'number'], ['currency', 'string']],
      rows: c.jobs.map((j) => ({ job_number: j.number, contractor_code: j.contractor, work_order_number: j.workOrder, raised_on: j.raisedOn, target_date: j.targetOn, completed_on: j.completedOn, job_cost: j.cost, currency: 'GBP' })),
    },
    {
      system: 'assets', table: 'sites', key: 'site_code',
      columns: [['site_code', 'string'], ['name', 'string'], ['site_type', 'string'], ['area', 'string']],
      rows: c.sites.map((s) => ({ site_code: s.code, name: s.name, site_type: s.kind, area: s.area })),
    },
    {
      system: 'assets', table: 'assets', key: 'asset_id', declares: [['site_code', 'sites', 'site_code']],
      columns: [['asset_id', 'string'], ['site_code', 'string'], ['asset_type', 'string'], ['model', 'string'], ['manufacturer_code', 'string'], ['installed_on', 'date'], ['critical', 'boolean']],
      rows: c.assets.map((a) => ({ asset_id: a.id, site_code: a.site, asset_type: a.kind, model: a.model, manufacturer_code: a.manufacturer, installed_on: a.installedOn, critical: a.critical })),
    },
    {
      system: 'assets', table: 'work_orders', key: 'work_order_number', declares: [['asset_id', 'assets', 'asset_id'], ['site_code', 'sites', 'site_code']],
      columns: [['work_order_number', 'string'], ['asset_id', 'string'], ['site_code', 'string'], ['work_type', 'string'], ['priority', 'string'], ['raised_on', 'date'], ['due_date', 'date'], ['completed_on', 'date'], ['status', 'string'], ['description', 'string']],
      rows: c.workOrders.map((w) => ({
        work_order_number: w.number, asset_id: w.asset, site_code: w.site, work_type: w.kind, priority: w.priority, raised_on: w.raisedOn, due_date: w.dueOn,
        completed_on: w.completedOn, status: w.completedOn === null ? 'open' : 'completed', description: w.description,
      })),
    },
    {
      system: 'assets', table: 'inspections', key: 'inspection_number',
      columns: [['inspection_number', 'string'], ['receipt_number', 'string'], ['lot_number', 'string'], ['item_code', 'string'], ['supplier_code', 'string'], ['inspected_on', 'date'], ['sample_size', 'integer'], ['defects_found', 'integer'], ['result', 'string']],
      rows: c.inspections.map((i) => ({ inspection_number: i.id, receipt_number: i.receipt, lot_number: i.lot, item_code: i.item, supplier_code: i.supplier, inspected_on: i.inspectedOn, sample_size: i.sampled, defects_found: i.defects, result: i.result })),
    },
    {
      system: 'assets', table: 'defect_notices', key: 'notice_number',
      columns: [['notice_number', 'string'], ['lot_number', 'string'], ['item_code', 'string'], ['supplier_code', 'string'], ['raised_on', 'date'], ['severity', 'string'], ['status', 'string'], ['description', 'string']],
      rows: c.notices.map((n) => ({ notice_number: n.number, lot_number: n.lot, item_code: n.item, supplier_code: n.supplier, raised_on: n.raisedOn, severity: n.severity, status: n.open ? 'open' : 'closed', description: n.description })),
    },
    {
      system: 'customers', table: 'customers', key: 'account_number',
      columns: [['account_number', 'string'], ['name', 'string'], ['customer_type', 'string'], ['area', 'string'], ['customer_since', 'date']],
      rows: c.customers.map((x) => ({ account_number: x.account, name: x.name, customer_type: x.kind, area: x.area, customer_since: x.since })),
    },
    {
      system: 'customers', table: 'premises', key: 'premise_id', declares: [['account_number', 'customers', 'account_number']],
      columns: [['premise_id', 'string'], ['account_number', 'string'], ['address', 'string'], ['postcode', 'string'], ['supply_zone', 'string']],
      rows: c.premises.map((p) => ({ premise_id: p.id, account_number: p.account, address: p.address, postcode: p.postcode, supply_zone: p.zone })),
    },
    {
      system: 'customers', table: 'meter_batches', key: 'batch_number',
      columns: [['batch_number', 'string'], ['item_code', 'string'], ['supplier_code', 'string'], ['received_on', 'date'], ['quantity', 'integer']],
      rows: c.meterLots.map((l) => ({ batch_number: l.lot, item_code: l.item, supplier_code: l.supplier, received_on: l.receivedOn, quantity: l.quantity })),
    },
    {
      system: 'customers', table: 'meters', key: 'serial_number', declares: [['batch_number', 'meter_batches', 'batch_number'], ['premise_id', 'premises', 'premise_id']],
      columns: [['serial_number', 'string'], ['item_code', 'string'], ['batch_number', 'string'], ['premise_id', 'string'], ['installed_on', 'date'], ['smart', 'boolean']],
      rows: c.meters.map((m) => ({ serial_number: m.serial, item_code: m.item, batch_number: m.lot, premise_id: m.premise, installed_on: m.installedOn, smart: m.smart })),
    },
    {
      system: 'customers', table: 'complaints', key: 'complaint_number', declares: [['account_number', 'customers', 'account_number'], ['meter_serial', 'meters', 'serial_number']],
      columns: [['complaint_number', 'string'], ['account_number', 'string'], ['meter_serial', 'string'], ['raised_on', 'date'], ['category', 'string'], ['resolved', 'boolean'], ['compensation', 'number'], ['currency', 'string']],
      rows: c.complaints.map((x) => ({ complaint_number: x.number, account_number: x.account, meter_serial: x.meter, raised_on: x.raisedOn, category: x.category, resolved: x.resolved, compensation: x.compensation, currency: 'GBP' })),
    },
  ];
  const supplierName = new Map(c.suppliers.map((s) => [s.code, s.name]));
  const itemName = new Map(c.items.map((i) => [i.code, i.name]));
  const customerName = new Map(c.customers.map((x) => [x.account, x.name]));
  const siteName = new Map(c.sites.map((s) => [s.code, s.name]));
  return {
    name: 'clean', tables,
    shows: (ref) => {
      switch (ref.kind) {
        case 'supplier': return [supplierName.get(ref.id)!, ref.id];
        case 'part': return [itemName.get(ref.id)!, ref.id];
        case 'customer': return [customerName.get(ref.id)!, ref.id];
        case 'result': return [ref.id, ref.id === 'pass' ? 'passed' : 'failed'];
        case 'x-site': return [siteName.get(ref.id)!, ref.id];
        default: return [ref.id];
      }
    },
    understanding: understandingOf({
      supplier: ['finance', 'suppliers', 'supplier_code'], item: ['finance', 'items', 'item_code'], po: ['finance', 'purchase_orders', 'po_number'],
      receipt: ['finance', 'goods_receipts', 'receipt_number'], lot: ['customers', 'meter_batches', 'batch_number'], site: ['assets', 'sites', 'site_code'],
      receiptLot: ['finance', 'goods_receipts', 'lot_number'],
      asset: ['assets', 'assets', 'asset_id'], workOrder: ['assets', 'work_orders', 'work_order_number'], account: ['customers', 'customers', 'account_number'],
      premise: ['customers', 'premises', 'premise_id'], meter: ['customers', 'meters', 'serial_number'],
      holders: {
        supplier: [['finance', 'items', 'supplier_code'], ['finance', 'purchase_orders', 'supplier_code'], ['finance', 'goods_receipts', 'supplier_code'], ['finance', 'contractor_jobs', 'contractor_code'],
          ['assets', 'assets', 'manufacturer_code'], ['assets', 'inspections', 'supplier_code'], ['assets', 'defect_notices', 'supplier_code'], ['customers', 'meter_batches', 'supplier_code']],
        item: [['finance', 'purchase_orders', 'item_code'], ['finance', 'goods_receipts', 'item_code'], ['assets', 'inspections', 'item_code'], ['assets', 'defect_notices', 'item_code'],
          ['customers', 'meter_batches', 'item_code'], ['customers', 'meters', 'item_code']],
        po: [['finance', 'goods_receipts', 'po_number']],
        receipt: [['assets', 'inspections', 'receipt_number']],
        lot: [['customers', 'meters', 'batch_number']],
        receiptLot: [['assets', 'defect_notices', 'lot_number'], ['assets', 'inspections', 'lot_number']],
        asset: [['assets', 'work_orders', 'asset_id']],
        workOrder: [['finance', 'contractor_jobs', 'work_order_number']],
        account: [['customers', 'premises', 'account_number'], ['customers', 'complaints', 'account_number']],
        premise: [['customers', 'meters', 'premise_id']],
        site: [['assets', 'assets', 'site_code'], ['assets', 'work_orders', 'site_code'], ['customers', 'premises', 'supply_zone']],
        meter: [['customers', 'complaints', 'meter_serial']],
      },
    } as never, {
      titles: {
        suppliers: ['name'], items: ['description'], purchase_orders: ['po_number'], goods_receipts: ['lot_number', 'receipt_number'], contractor_jobs: ['job_number'],
        sites: ['name'], assets: ['asset_id'], work_orders: ['work_order_number'], inspections: ['inspection_number', 'lot_number'], defect_notices: ['notice_number', 'description'],
        customers: ['name'], premises: ['address', 'premise_id'], meter_batches: ['batch_number'], meters: ['serial_number'], complaints: ['complaint_number'],
      },
      dates: [['purchase_orders', 'ordered_on'], ['purchase_orders', 'promised_on'], ['goods_receipts', 'promised_on'], ['goods_receipts', 'received_on'], ['contractor_jobs', 'raised_on'],
        ['contractor_jobs', 'target_date'], ['contractor_jobs', 'completed_on'], ['assets', 'installed_on'], ['work_orders', 'raised_on'], ['work_orders', 'due_date'], ['work_orders', 'completed_on'],
        ['inspections', 'inspected_on'], ['defect_notices', 'raised_on'], ['customers', 'customer_since'], ['meter_batches', 'received_on'], ['meters', 'installed_on'], ['complaints', 'raised_on']],
      money: [['items', 'list_price'], ['purchase_orders', 'unit_price'], ['purchase_orders', 'order_value'], ['goods_receipts', 'unit_price'], ['goods_receipts', 'receipt_value'],
        ['contractor_jobs', 'job_cost'], ['complaints', 'compensation']],
      flags: [['assets', 'critical'], ['meters', 'smart'], ['complaints', 'resolved']],
    }),
  };
}

// ----------------------------------------------------------------------------------------------------------------- legacy

const COUNTRY: Record<string, string> = { Germany: 'DE', Sweden: 'SE', 'United Kingdom': 'GB' };
const VEND_TYP: Record<string, string> = { manufacturer: 'M', contractor: 'C', merchant: 'T' };
const UOM: Record<string, string> = { each: 'EA', kit: 'KIT', tonne: 'TO' };
const LOC_TYP: Record<string, string> = { 'Treatment works': 'TW', 'Pumping station': 'PS', 'Service reservoir': 'SR' };
const EQ_TYP: Record<string, string> = { Pump: 'PMP', 'Pressure reducing valve': 'PRV', 'Gate valve': 'GTV', 'Dosing pump': 'DSP', Kiosk: 'KSK' };
const PRI: Record<string, string> = { high: '1', medium: '2', low: '3' };
const SEV: Record<string, string> = { critical: '1', major: '2', minor: '3' };
const CAT: Record<string, string> = { 'High bill': 'HB', Leak: 'LK', 'Low pressure': 'LP', 'Discoloured water': 'DW', 'Billing error': 'BE', 'Meter fault': 'MF', 'Supply interruption': 'SI' };

function legacy(c: Water): Rendering {
  const vendNo = new Map(c.suppliers.map((s, i) => [s.code, `V${2001 + i}`]));
  const vendName = new Map(c.suppliers.map((s) => [s.code, s.name.toUpperCase()]));
  const matl = (code: string): string => `M${code.slice(3)}`;
  const matlDesc = new Map(c.items.map((i) => [i.code, i.name.toUpperCase()]));
  const poNo = new Map(c.purchaseOrders.map((p) => [p.po, `450000${p.po.slice(3)}`]));
  const grNo = new Map(c.receipts.map((x) => [x.id, `5000${x.id.slice(3)}`]));
  const woNo = (n: string): string => n.slice(3);
  const tables: Table[] = [
    {
      system: 'finance', table: 'VENDOR', key: 'VEND_NO',
      columns: [['VEND_NO', 'string'], ['VEND_NM', 'string'], ['VEND_TYP', 'string'], ['CNTRY', 'string'], ['CITY', 'string'], ['EMAIL', 'string']],
      rows: c.suppliers.map((s) => ({ VEND_NO: vendNo.get(s.code)!, VEND_NM: vendName.get(s.code)!, VEND_TYP: VEND_TYP[s.kind]!, CNTRY: COUNTRY[s.country]!, CITY: s.city.toUpperCase(), EMAIL: s.email })),
    },
    {
      system: 'finance', table: 'MATL', key: 'MATL_NO',
      columns: [['MATL_NO', 'string'], ['MATL_DESC', 'string'], ['MATL_GRP', 'string'], ['UOM', 'string'], ['VEND_NO', 'string'], ['LIST_PRC', 'number'], ['CURR', 'string']],
      rows: c.items.map((i) => ({ MATL_NO: matl(i.code), MATL_DESC: matlDesc.get(i.code)!, MATL_GRP: i.category.toUpperCase(), UOM: UOM[i.uom]!, VEND_NO: vendNo.get(i.supplier)!, LIST_PRC: i.basePrice, CURR: 'GBP' })),
    },
    {
      system: 'finance', table: 'PO_ITEM', key: 'PO_NO',
      columns: [['PO_NO', 'string'], ['VEND_NO', 'string'], ['MATL_NO', 'string'], ['ORD_QTY', 'integer'], ['NET_PRC', 'number'], ['CURR', 'string'], ['NET_VAL', 'number'], ['ORD_DT', 'string'], ['DLV_DT', 'string'], ['STAT', 'string']],
      rows: c.purchaseOrders.map((p) => ({
        PO_NO: poNo.get(p.po)!, VEND_NO: vendNo.get(p.supplier)!, MATL_NO: matl(p.item), ORD_QTY: p.quantity, NET_PRC: p.unitPrice, CURR: 'GBP', NET_VAL: p.orderValue,
        ORD_DT: yyyymmdd(p.orderedOn), DLV_DT: yyyymmdd(p.promisedOn), STAT: p.open ? 'O' : 'C',
      })),
    },
    {
      system: 'finance', table: 'GR_ITEM', key: 'GR_NO',
      columns: [['GR_NO', 'string'], ['PO_NO', 'string'], ['VEND_NO', 'string'], ['MATL_NO', 'string'], ['BATCH', 'string'], ['RCV_QTY', 'integer'], ['NET_PRC', 'number'], ['CURR', 'string'], ['GR_VAL', 'number'], ['DLV_DT', 'string'], ['RCV_DT', 'string']],
      rows: c.receipts.map((x) => ({
        GR_NO: grNo.get(x.id)!, PO_NO: poNo.get(x.po)!, VEND_NO: vendNo.get(x.supplier)!, MATL_NO: matl(x.item), BATCH: x.lot, RCV_QTY: x.quantity, NET_PRC: x.unitPrice,
        CURR: 'GBP', GR_VAL: x.value, DLV_DT: yyyymmdd(x.promisedOn), RCV_DT: yyyymmdd(x.receivedOn),
      })),
    },
    {
      system: 'finance', table: 'CTR_JOB', key: 'JOB_NO',
      columns: [['JOB_NO', 'string'], ['VEND_NO', 'string'], ['WO_NO', 'string'], ['RAISED_DT', 'string'], ['TGT_DT', 'string'], ['CMPL_DT', 'string'], ['JOB_COST', 'number'], ['CURR', 'string']],
      rows: c.jobs.map((j) => ({
        JOB_NO: j.number.slice(3), VEND_NO: vendNo.get(j.contractor)!, WO_NO: woNo(j.workOrder), RAISED_DT: yyyymmdd(j.raisedOn), TGT_DT: yyyymmdd(j.targetOn),
        CMPL_DT: j.completedOn === null ? '00000000' : yyyymmdd(j.completedOn), JOB_COST: j.cost, CURR: 'GBP',
      })),
    },
    {
      system: 'assets', table: 'LOCN', key: 'LOC_CD',
      columns: [['LOC_CD', 'string'], ['LOC_DESC', 'string'], ['LOC_TYP', 'string'], ['AREA', 'string']],
      rows: c.sites.map((s) => ({ LOC_CD: s.code, LOC_DESC: s.name.toUpperCase(), LOC_TYP: LOC_TYP[s.kind]!, AREA: s.area === 'North' ? 'N' : 'S' })),
    },
    {
      system: 'assets', table: 'EQUIP', key: 'EQ_NO',
      columns: [['EQ_NO', 'string'], ['LOC_CD', 'string'], ['EQ_TYP', 'string'], ['MODEL', 'string'], ['MFR_NO', 'string'], ['INST_DT', 'string'], ['CRIT_FLG', 'string']],
      rows: c.assets.map((a) => ({ EQ_NO: a.id.replace('-', ''), LOC_CD: a.site, EQ_TYP: EQ_TYP[a.kind]!, MODEL: a.model.toUpperCase(), MFR_NO: vendNo.get(a.manufacturer)!, INST_DT: yyyymmdd(a.installedOn), CRIT_FLG: yn(a.critical) })),
    },
    {
      system: 'assets', table: 'WORKORD', key: 'WO_NO',
      columns: [['WO_NO', 'string'], ['EQ_NO', 'string'], ['LOC_CD', 'string'], ['WO_TYP', 'string'], ['PRI', 'string'], ['RAISED_DT', 'string'], ['DUE_DT', 'string'], ['CMPL_DT', 'string'], ['STAT', 'string'], ['DESCR', 'string']],
      rows: c.workOrders.map((w) => ({
        WO_NO: woNo(w.number), EQ_NO: w.asset.replace('-', ''), LOC_CD: w.site, WO_TYP: w.kind === 'planned' ? 'PM' : 'CM', PRI: PRI[w.priority]!, RAISED_DT: yyyymmdd(w.raisedOn),
        DUE_DT: yyyymmdd(w.dueOn), CMPL_DT: w.completedOn === null ? '00000000' : yyyymmdd(w.completedOn), STAT: w.completedOn === null ? 'OPEN' : 'COMP', DESCR: w.description.toUpperCase(),
      })),
    },
    {
      system: 'assets', table: 'GI_INSP', key: 'INSP_NO',
      columns: [['INSP_NO', 'string'], ['GR_NO', 'string'], ['BATCH', 'string'], ['MATL_NO', 'string'], ['VEND_NO', 'string'], ['INSP_DT', 'string'], ['SMPL_QTY', 'integer'], ['DEF_QTY', 'integer'], ['RSLT', 'string']],
      rows: c.inspections.map((i) => ({
        INSP_NO: `0200${i.id.slice(3)}`, GR_NO: grNo.get(i.receipt)!, BATCH: i.lot, MATL_NO: matl(i.item), VEND_NO: vendNo.get(i.supplier)!, INSP_DT: yyyymmdd(i.inspectedOn),
        SMPL_QTY: i.sampled, DEF_QTY: i.defects, RSLT: i.result === 'pass' ? 'A' : 'R',
      })),
    },
    {
      system: 'assets', table: 'QNOTE', key: 'QN_NO',
      columns: [['QN_NO', 'string'], ['BATCH', 'string'], ['MATL_NO', 'string'], ['VEND_NO', 'string'], ['RAISED_DT', 'string'], ['SEV', 'string'], ['STAT', 'string'], ['DESCR', 'string']],
      rows: c.notices.map((n) => ({ QN_NO: n.number.slice(3), BATCH: n.lot, MATL_NO: matl(n.item), VEND_NO: vendNo.get(n.supplier)!, RAISED_DT: yyyymmdd(n.raisedOn), SEV: SEV[n.severity]!, STAT: n.open ? 'O' : 'C', DESCR: n.description.toUpperCase() })),
    },
    {
      system: 'customers', table: 'ACCT', key: 'ACCT_NO',
      columns: [['ACCT_NO', 'string'], ['ACCT_NM', 'string'], ['ACCT_TYP', 'string'], ['AREA', 'string'], ['OPEN_DT', 'string']],
      rows: c.customers.map((x) => ({ ACCT_NO: x.account, ACCT_NM: x.name.toUpperCase(), ACCT_TYP: x.kind === 'domestic' ? 'D' : 'B', AREA: x.area === 'North' ? 'N' : 'S', OPEN_DT: yyyymmdd(x.since) })),
    },
    {
      system: 'customers', table: 'PREM', key: 'PREM_NO',
      columns: [['PREM_NO', 'string'], ['ACCT_NO', 'string'], ['ADDR1', 'string'], ['PCODE', 'string'], ['ZONE', 'string']],
      rows: c.premises.map((p) => ({ PREM_NO: p.id.slice(3), ACCT_NO: p.account, ADDR1: p.address.toUpperCase(), PCODE: p.postcode, ZONE: p.zone })),
    },
    {
      system: 'customers', table: 'MTR_BATCH', key: 'BATCH_NO',
      columns: [['BATCH_NO', 'string'], ['MATL_NO', 'string'], ['VEND_NO', 'string'], ['RCV_DT', 'string'], ['QTY', 'integer']],
      rows: c.meterLots.map((l) => ({ BATCH_NO: l.lot, MATL_NO: matl(l.item), VEND_NO: vendNo.get(l.supplier)!, RCV_DT: yyyymmdd(l.receivedOn), QTY: l.quantity })),
    },
    {
      system: 'customers', table: 'MTR', key: 'MTR_SER',
      columns: [['MTR_SER', 'string'], ['MATL_NO', 'string'], ['BATCH_NO', 'string'], ['PREM_NO', 'string'], ['INST_DT', 'string'], ['AMR_FLG', 'string']],
      rows: c.meters.map((m) => ({ MTR_SER: m.serial, MATL_NO: matl(m.item), BATCH_NO: m.lot, PREM_NO: m.premise.slice(3), INST_DT: yyyymmdd(m.installedOn), AMR_FLG: yn(m.smart) })),
    },
    {
      system: 'customers', table: 'CMPLNT', key: 'CMP_NO',
      columns: [['CMP_NO', 'string'], ['ACCT_NO', 'string'], ['MTR_SER', 'string'], ['RAISED_DT', 'string'], ['CAT_CD', 'string'], ['RESOLVED', 'string'], ['COMP_AMT', 'number'], ['CURR', 'string']],
      rows: c.complaints.map((x) => ({ CMP_NO: x.number.slice(3), ACCT_NO: x.account, MTR_SER: x.meter, RAISED_DT: yyyymmdd(x.raisedOn), CAT_CD: CAT[x.category]!, RESOLVED: yn(x.resolved), COMP_AMT: x.compensation, CURR: 'GBP' })),
    },
  ];
  const customerName = new Map(c.customers.map((x) => [x.account, x.name.toUpperCase()]));
  const siteName = new Map(c.sites.map((s) => [s.code, s.name.toUpperCase()]));
  return {
    name: 'legacy', tables,
    shows: (ref) => {
      switch (ref.kind) {
        case 'supplier': return [vendName.get(ref.id)!, vendNo.get(ref.id)!];
        case 'part': return [matlDesc.get(ref.id)!, matl(ref.id)];
        case 'po': return [poNo.get(ref.id)!];
        case 'customer': return [customerName.get(ref.id)!, ref.id];
        // The code, or what a person said it means when Silo asked (accepted, rejected).
        case 'result': return ref.id === 'pass' ? ['A', 'pass', 'passed', 'accepted', 'accept'] : ['R', 'fail', 'failed', 'rejected', 'reject'];
        case 'x-site': return [siteName.get(ref.id)!, ref.id];
        case 'x-category': return [CAT[ref.id] ?? ref.id, ref.id, ref.id.toLowerCase()];
        case 'x-complaint': return [ref.id.slice(3)];
        case 'x-job': return [ref.id.slice(3)];
        case 'x-wo': return [ref.id.slice(3)];
        default: return [ref.id];
      }
    },
    codes: {
      'vendor.vend_typ': { M: 'manufacturer', C: 'contractor', T: 'merchant' }, 'vendor.cntry': Object.fromEntries(Object.entries(COUNTRY).map(([name, code]) => [code, name])),
      'matl.uom': { EA: 'each', KIT: 'kit', TO: 'tonne' }, 'po_item.stat': { O: 'open', C: 'closed' },
      'locn.loc_typ': { TW: 'treatment works', PS: 'pumping station', SR: 'service reservoir' }, 'locn.area': { N: 'north', S: 'south' },
      'equip.eq_typ': { PMP: 'pump', PRV: 'pressure reducing valve', GTV: 'gate valve', DSP: 'dosing pump', KSK: 'kiosk' },
      'workord.wo_typ': { PM: 'planned', CM: 'reactive' }, 'workord.stat': { OPEN: 'open', COMP: 'completed' }, 'workord.pri': { 1: 'high', 2: 'medium', 3: 'low' },
      'gi_insp.rslt': { A: 'passed', R: 'failed' }, 'qnote.sev': { 1: 'critical', 2: 'major', 3: 'minor' }, 'qnote.stat': { O: 'open', C: 'closed' },
      'acct.acct_typ': { D: 'domestic', B: 'business' }, 'acct.area': { N: 'north', S: 'south' },
      'prem.zone': Object.fromEntries(c.sites.map((x) => [x.code, x.name])),
      'cmplnt.cat_cd': Object.fromEntries(Object.entries(CAT).map(([name, code]) => [code, name.toLowerCase()])),
    },
    understanding: understandingOf({
      supplier: ['finance', f('VENDOR'), f('VEND_NO')], item: ['finance', f('MATL'), f('MATL_NO')], po: ['finance', f('PO_ITEM'), f('PO_NO')],
      receipt: ['finance', f('GR_ITEM'), f('GR_NO')], lot: ['customers', f('MTR_BATCH'), f('BATCH_NO')], site: ['assets', f('LOCN'), f('LOC_CD')],
      receiptLot: ['finance', f('GR_ITEM'), f('BATCH')],
      asset: ['assets', f('EQUIP'), f('EQ_NO')], workOrder: ['assets', f('WORKORD'), f('WO_NO')], account: ['customers', f('ACCT'), f('ACCT_NO')],
      premise: ['customers', f('PREM'), f('PREM_NO')], meter: ['customers', f('MTR'), f('MTR_SER')],
      holders: {
        supplier: [['finance', 'matl', 'vend_no'], ['finance', 'po_item', 'vend_no'], ['finance', 'gr_item', 'vend_no'], ['finance', 'ctr_job', 'vend_no'],
          ['assets', 'equip', 'mfr_no'], ['assets', 'gi_insp', 'vend_no'], ['assets', 'qnote', 'vend_no'], ['customers', 'mtr_batch', 'vend_no']],
        item: [['finance', 'po_item', 'matl_no'], ['finance', 'gr_item', 'matl_no'], ['assets', 'gi_insp', 'matl_no'], ['assets', 'qnote', 'matl_no'],
          ['customers', 'mtr_batch', 'matl_no'], ['customers', 'mtr', 'matl_no']],
        po: [['finance', 'gr_item', 'po_no']],
        receipt: [['assets', 'gi_insp', 'gr_no']],
        lot: [['customers', 'mtr', 'batch_no']],
        receiptLot: [['assets', 'qnote', 'batch'], ['assets', 'gi_insp', 'batch']],
        asset: [['assets', 'workord', 'eq_no']],
        workOrder: [['finance', 'ctr_job', 'wo_no']],
        account: [['customers', 'prem', 'acct_no'], ['customers', 'cmplnt', 'acct_no']],
        premise: [['customers', 'mtr', 'prem_no']],
        site: [['assets', 'equip', 'loc_cd'], ['assets', 'workord', 'loc_cd'], ['customers', 'prem', 'zone']],
        meter: [['customers', 'cmplnt', 'mtr_ser']],
      } as Record<string, Place[]>,
    } as never, {
      titles: {
        vendor: ['vend_nm'], matl: ['matl_desc'], po_item: ['po_no'], gr_item: ['batch', 'gr_no'], ctr_job: ['job_no'], locn: ['loc_desc'], equip: ['eq_no'],
        workord: ['wo_no'], gi_insp: ['insp_no', 'batch'], qnote: ['qn_no', 'descr'], acct: ['acct_nm'], prem: ['addr1', 'prem_no'], mtr_batch: ['batch_no'], mtr: ['mtr_ser'], cmplnt: ['cmp_no'],
      },
      dates: [['po_item', 'ord_dt'], ['po_item', 'dlv_dt'], ['gr_item', 'dlv_dt'], ['gr_item', 'rcv_dt'], ['ctr_job', 'raised_dt'], ['ctr_job', 'tgt_dt'], ['ctr_job', 'cmpl_dt'],
        ['equip', 'inst_dt'], ['workord', 'raised_dt'], ['workord', 'due_dt'], ['workord', 'cmpl_dt'], ['gi_insp', 'insp_dt'], ['qnote', 'raised_dt'], ['acct', 'open_dt'],
        ['mtr_batch', 'rcv_dt'], ['mtr', 'inst_dt'], ['cmplnt', 'raised_dt']],
      money: [['matl', 'list_prc'], ['po_item', 'net_prc'], ['po_item', 'net_val'], ['gr_item', 'net_prc'], ['gr_item', 'gr_val'], ['ctr_job', 'job_cost'], ['cmplnt', 'comp_amt']],
      flags: [['equip', 'crit_flg'], ['mtr', 'amr_flg'], ['cmplnt', 'resolved']],
    }),
  };
}

/** What a reference is, in words a question uses: kept beside the renderings so the questions read the same in both. */
export const supplierOf = (c: Water, code: string): string => kindOf(code, c).name;
export type { Ref };
