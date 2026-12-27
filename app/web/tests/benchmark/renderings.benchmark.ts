// The benchmark company's systems (D407), in two renderings of the same business (company.benchmark.ts):
//
//   clean:  a modern database: readable table and column names, dates typed as dates, primary keys, unique keys and the
//           foreign keys inside each system declared.
//   legacy: an older one: abbreviated upper-case names, dates held as YYYYMMDD text, Y/N flags, decision and status
//           codes, failure modes as codes in a code table, vendor names in capitals; primary keys only, no foreign or
//           unique keys declared (as SAP and many legacy databases declare none).
//
// Three systems in each: an ERP, a quality system and a production system (MES). Each is described to Silo as the
// database describes itself (what discovery reads from its catalogue): tables, columns and their types, keys. Nothing
// else: no labels, no links across systems, no titles. What Silo should come to understand is listed beside it
// (`understanding`), so the benchmark can score how much it did.

import type { BomLine, Company, InspectionResult } from './company.benchmark.ts';

export type RenderingName = 'clean' | 'legacy';
/** A system's key in its company (Harrowgate's erp, quality and production; another company's own). */
export type SystemKey = string;
type FieldType = 'string' | 'integer' | 'number' | 'boolean' | 'date' | 'date-time';
type Row = Record<string, string | number | boolean | null>;

export interface Table {
  system: SystemKey;
  /** The table's name in its database (the REST path the stand-in serves it at). */
  table: string;
  key: string;
  unique?: string[];
  /** Foreign keys the database declares: [column, table, column]. */
  declares?: [string, string, string][];
  columns: [string, FieldType][];
  rows: Row[];
}

/** A thing the questions name, shown as the rendering shows it: any of these strings means it is there. */
export type Ref =
  | { kind: 'supplier' | 'part' | 'product' | 'customer' | 'lot' | 'serial' | 'rma' | 'ncr' | 'po' | 'failure' | 'text'; id: string }
  | { kind: 'result'; id: InspectionResult }
  /** Another company's own kinds of thing (D417): a site, an asset, a work order, a meter, a complaint category. */
  | { kind: `x-${string}`; id: string };

export interface Understanding {
  /** Every join a person would draw: [system, table, column] to [system, table, column]; the second is the referenced side. */
  joins: { from: [SystemKey, string, string]; to: [SystemKey, string, string]; across: boolean }[];
  /** Per table, the columns a person reads as its title; empty where only a composed title reads well (a part on a BOM). */
  titles: Record<string, string[]>;
  /** [table, column] of dates, money amounts and yes/no flags. */
  dates: [string, string][];
  money: [string, string][];
  flags: [string, string][];
}

export interface Rendering {
  name: RenderingName;
  tables: Table[];
  shows: (ref: Ref) => string[];
  understanding: Understanding;
  /**
   * D417: what each coded column's codes mean, as the person setting the system up knows them ('table.column', lower
   * case): they confirm Silo's suggestion where it is right and give the meaning where it is missing or wrong.
   */
  codes?: Record<string, Record<string, string>>;
}

const SYSTEM_NAMES: Record<SystemKey, string> = {
  erp: 'ERP', quality: 'Quality', production: 'Production', finance: 'Finance', assets: 'Assets', customers: 'Customers', plm: 'PLM', mes: 'MES', purchasing: 'Purchasing',
};
export const systemName = (company: string, system: SystemKey): string => `${company} ${SYSTEM_NAMES[system] ?? system}`;

export function render(company: Company, name: RenderingName): Rendering {
  return name === 'clean' ? clean(company) : legacy(company);
}

/** Columns as lower snake case, as a manifest names a field (its path is the column as the database writes it). */
export const fieldName = (column: string): string => column.toLowerCase();

// ----------------------------------------------------------------------------------------------------------------- clean

function clean(c: Company): Rendering {
  const supplierName = new Map(c.suppliers.map((s) => [s.code, s.name]));
  const partName = new Map(c.components.map((p) => [p.part, p.name]));
  const tables: Table[] = [
    {
      system: 'erp', table: 'suppliers', key: 'supplier_code',
      columns: [['supplier_code', 'string'], ['name', 'string'], ['country', 'string'], ['city', 'string'], ['category', 'string'], ['approved_since', 'date'], ['contact_email', 'string']],
      rows: c.suppliers.map((s) => ({ supplier_code: s.code, name: s.name, country: s.country, city: s.city, category: s.category, approved_since: s.approvedSince, contact_email: s.email })),
    },
    {
      system: 'erp', table: 'components', key: 'part_number',
      columns: [['part_number', 'string'], ['name', 'string'], ['category', 'string'], ['unit_of_measure', 'string'], ['lead_time_days', 'integer'], ['critical', 'boolean'], ['standard_cost', 'number'], ['currency', 'string']],
      rows: c.components.map((p) => ({
        part_number: p.part, name: p.name, category: p.category, unit_of_measure: p.uom, lead_time_days: p.leadTimeDays, critical: p.critical,
        standard_cost: p.sources[0]!.basePrice, currency: 'GBP',
      })),
    },
    {
      system: 'erp', table: 'approved_suppliers', key: 'approval_id',
      declares: [['supplier_code', 'suppliers', 'supplier_code'], ['part_number', 'components', 'part_number']],
      columns: [['approval_id', 'integer'], ['supplier_code', 'string'], ['part_number', 'string'], ['status', 'string'], ['single_source', 'boolean'], ['lead_time_days', 'integer'], ['latest_unit_price', 'number'], ['currency', 'string'], ['approved_since', 'date']],
      rows: c.approved.map((a, i) => ({
        approval_id: i + 1, supplier_code: a.supplier, part_number: a.part, status: a.preferred ? 'preferred' : 'second source', single_source: a.singleSource,
        lead_time_days: a.leadTimeDays, latest_unit_price: a.latestUnitPrice, currency: 'GBP', approved_since: a.approvedSince,
      })),
    },
    {
      system: 'erp', table: 'purchase_orders', key: 'po_number',
      declares: [['supplier_code', 'suppliers', 'supplier_code'], ['part_number', 'components', 'part_number']],
      columns: [['po_number', 'string'], ['supplier_code', 'string'], ['part_number', 'string'], ['quantity', 'integer'], ['unit_price', 'number'], ['currency', 'string'], ['order_value', 'number'], ['ordered_on', 'date'], ['promised_on', 'date'], ['status', 'string']],
      rows: c.purchaseOrders.map((p) => ({
        po_number: p.po, supplier_code: p.supplier, part_number: p.part, quantity: p.quantity, unit_price: p.unitPrice, currency: 'GBP', order_value: p.orderValue,
        ordered_on: p.orderedOn, promised_on: p.promisedOn, status: p.open ? 'open' : 'received',
      })),
    },
    {
      system: 'erp', table: 'deliveries', key: 'delivery_id', unique: ['lot_number'],
      declares: [['po_number', 'purchase_orders', 'po_number'], ['supplier_code', 'suppliers', 'supplier_code'], ['part_number', 'components', 'part_number']],
      columns: [['delivery_id', 'string'], ['po_number', 'string'], ['supplier_code', 'string'], ['part_number', 'string'], ['lot_number', 'string'], ['quantity_received', 'integer'], ['unit_price', 'number'], ['currency', 'string'], ['line_value', 'number'], ['promised_on', 'date'], ['received_on', 'date'], ['days_late', 'integer']],
      rows: c.deliveries.map((d) => ({
        delivery_id: d.id, po_number: d.po, supplier_code: d.supplier, part_number: d.part, lot_number: d.lot, quantity_received: d.quantity, unit_price: d.unitPrice,
        currency: 'GBP', line_value: d.lineValue, promised_on: d.promisedOn, received_on: d.receivedOn, days_late: d.daysLate,
      })),
    },
    {
      system: 'quality', table: 'inspections', key: 'inspection_id',
      columns: [['inspection_id', 'string'], ['delivery_id', 'string'], ['lot_number', 'string'], ['part_number', 'string'], ['supplier_code', 'string'], ['inspected_on', 'date'], ['sample_size', 'integer'], ['defects_found', 'integer'], ['result', 'string'], ['inspector', 'string']],
      rows: c.inspections.map((i) => ({
        inspection_id: i.id, delivery_id: i.delivery, lot_number: i.lot, part_number: i.part, supplier_code: i.supplier, inspected_on: i.inspectedOn,
        sample_size: i.sampleSize, defects_found: i.defects, result: i.result, inspector: i.inspector,
      })),
    },
    {
      system: 'quality', table: 'non_conformances', key: 'ncr_number',
      columns: [['ncr_number', 'string'], ['lot_number', 'string'], ['part_number', 'string'], ['supplier_code', 'string'], ['raised_on', 'date'], ['defect_type', 'string'], ['severity', 'string'], ['status', 'string'], ['quantity_affected', 'integer'], ['disposition', 'string'], ['description', 'string']],
      rows: c.ncrs.map((n) => ({
        ncr_number: n.number, lot_number: n.lot, part_number: n.part, supplier_code: n.supplier, raised_on: n.raisedOn, defect_type: n.defectType, severity: n.severity,
        status: n.open ? 'open' : 'closed', quantity_affected: n.quantityAffected, disposition: n.disposition, description: n.description,
      })),
    },
    {
      system: 'production', table: 'products', key: 'product_code',
      columns: [['product_code', 'string'], ['name', 'string'], ['family', 'string'], ['list_price', 'number'], ['currency', 'string']],
      rows: c.products.map((p) => ({ product_code: p.code, name: p.name, family: p.family, list_price: p.listPrice, currency: 'GBP' })),
    },
    {
      system: 'production', table: 'bom_lines', key: 'bom_line_id',
      declares: [['product_code', 'products', 'product_code']],
      columns: [['bom_line_id', 'integer'], ['product_code', 'string'], ['line_position', 'integer'], ['part_number', 'string'], ['quantity_per', 'integer']],
      rows: c.bom.map((b: BomLine) => ({ bom_line_id: b.line, product_code: b.product, line_position: b.position, part_number: b.part, quantity_per: b.quantityPer })),
    },
    {
      system: 'production', table: 'builds', key: 'serial_number',
      declares: [['product_code', 'products', 'product_code']],
      columns: [['serial_number', 'string'], ['product_code', 'string'], ['work_order', 'string'], ['built_on', 'date'], ['customer', 'string'], ['shipped_on', 'date'], ['status', 'string']],
      rows: c.builds.map((b) => ({
        serial_number: b.serial, product_code: b.product, work_order: b.workOrder, built_on: b.builtOn, customer: b.customer, shipped_on: b.shippedOn,
        status: b.shippedOn === null ? 'awaiting shipment' : 'shipped',
      })),
    },
    {
      system: 'production', table: 'build_parts', key: 'trace_id',
      declares: [['serial_number', 'builds', 'serial_number']],
      columns: [['trace_id', 'integer'], ['serial_number', 'string'], ['part_number', 'string'], ['lot_number', 'string'], ['quantity_used', 'integer']],
      rows: c.buildParts.map((p) => ({ trace_id: p.trace, serial_number: p.serial, part_number: p.part, lot_number: p.lot, quantity_used: p.quantity })),
    },
    {
      system: 'production', table: 'field_returns', key: 'rma_number',
      declares: [['serial_number', 'builds', 'serial_number']],
      columns: [['rma_number', 'string'], ['serial_number', 'string'], ['customer', 'string'], ['returned_on', 'date'], ['failure_mode', 'string'], ['warranty_cost', 'number'], ['currency', 'string'], ['status', 'string']],
      rows: c.returns.map((r) => ({
        rma_number: r.rma, serial_number: r.serial, customer: r.customer, returned_on: r.returnedOn, failure_mode: r.failureMode, warranty_cost: r.warrantyCost,
        currency: 'GBP', status: r.underInvestigation ? 'under investigation' : 'closed',
      })),
    },
  ];
  return {
    name: 'clean', tables,
    shows: (ref) => {
      switch (ref.kind) {
        case 'supplier': return [supplierName.get(ref.id)!, ref.id];
        case 'part': return [partName.get(ref.id)!, ref.id];
        case 'product': return [ref.id, c.products.find((p) => p.code === ref.id)!.name];
        default: return [ref.id];
      }
    },
    understanding: understandingOf({
      supplier: ['erp', 'suppliers', 'supplier_code'], part: ['erp', 'components', 'part_number'], po: ['erp', 'purchase_orders', 'po_number'],
      delivery: ['erp', 'deliveries', 'delivery_id'], lot: ['erp', 'deliveries', 'lot_number'], product: ['production', 'products', 'product_code'],
      build: ['production', 'builds', 'serial_number'],
      holders: {
        supplier: [['erp', 'approved_suppliers', 'supplier_code'], ['erp', 'purchase_orders', 'supplier_code'], ['erp', 'deliveries', 'supplier_code'], ['quality', 'inspections', 'supplier_code'], ['quality', 'non_conformances', 'supplier_code']],
        part: [['erp', 'approved_suppliers', 'part_number'], ['erp', 'purchase_orders', 'part_number'], ['erp', 'deliveries', 'part_number'], ['quality', 'inspections', 'part_number'], ['quality', 'non_conformances', 'part_number'], ['production', 'bom_lines', 'part_number'], ['production', 'build_parts', 'part_number']],
        po: [['erp', 'deliveries', 'po_number']],
        delivery: [['quality', 'inspections', 'delivery_id']],
        lot: [['quality', 'inspections', 'lot_number'], ['quality', 'non_conformances', 'lot_number'], ['production', 'build_parts', 'lot_number']],
        product: [['production', 'bom_lines', 'product_code'], ['production', 'builds', 'product_code']],
        build: [['production', 'build_parts', 'serial_number'], ['production', 'field_returns', 'serial_number']],
      },
    }, {
      titles: {
        suppliers: ['name'], components: ['name'], approved_suppliers: [], purchase_orders: ['po_number'], deliveries: ['lot_number', 'delivery_id'],
        inspections: ['inspection_id', 'lot_number'], non_conformances: ['ncr_number'], products: ['name', 'product_code'], bom_lines: [], builds: ['serial_number'],
        build_parts: [], field_returns: ['rma_number'],
      },
      dates: [['suppliers', 'approved_since'], ['approved_suppliers', 'approved_since'], ['purchase_orders', 'ordered_on'], ['purchase_orders', 'promised_on'], ['deliveries', 'promised_on'],
        ['deliveries', 'received_on'], ['inspections', 'inspected_on'], ['non_conformances', 'raised_on'], ['builds', 'built_on'], ['builds', 'shipped_on'], ['field_returns', 'returned_on']],
      money: [['components', 'standard_cost'], ['approved_suppliers', 'latest_unit_price'], ['purchase_orders', 'unit_price'], ['purchase_orders', 'order_value'], ['deliveries', 'unit_price'],
        ['deliveries', 'line_value'], ['products', 'list_price'], ['field_returns', 'warranty_cost']],
      flags: [['components', 'critical'], ['approved_suppliers', 'single_source']],
    }),
  };
}

// ---------------------------------------------------------------------------------------------------------------- legacy

const COUNTRY: Record<string, string> = { Germany: 'DE', Japan: 'JP', 'United Kingdom': 'GB', 'Czech Republic': 'CZ', Sweden: 'SE' };
export const yyyymmdd = (iso: string | null): string | null => (iso === null ? null : iso.replace(/-/g, ''));
export const yn = (b: boolean): string => (b ? 'Y' : 'N');
/** Usage decisions, as a QM module codes them: accept, accept with conditions, reject. */
const DECISION: Record<InspectionResult, string> = { pass: 'A', conditional: 'C', fail: 'R' };

function legacy(c: Company): Rendering {
  const vendorNo = new Map(c.suppliers.map((s, i) => [s.code, `V${1001 + i}`]));
  const vendorName = new Map(c.suppliers.map((s) => [s.code, s.name.toUpperCase()]));
  const matl = (part: string): string => part.replace('-', '');
  const partName = new Map(c.components.map((p) => [p.part, p.name]));
  const poNo = new Map(c.purchaseOrders.map((p) => [p.po, `45000${p.po.slice(3)}`]));
  const grNo = new Map(c.deliveries.map((d) => [d.id, `50000${d.id.slice(4)}`]));
  const modes = [...new Set(c.returns.map((r) => r.failureMode))].sort();
  const failCode = new Map(modes.map((m, i) => [m, `F${String(i + 1).padStart(2, '0')}`]));
  const tables: Table[] = [
    {
      system: 'erp', table: 'VENDOR', key: 'VEND_NO',
      columns: [['VEND_NO', 'string'], ['VEND_NM', 'string'], ['CNTRY', 'string'], ['CITY', 'string'], ['VEND_GRP', 'string'], ['APPR_DT', 'string'], ['EMAIL', 'string']],
      rows: c.suppliers.map((s) => ({ VEND_NO: vendorNo.get(s.code)!, VEND_NM: vendorName.get(s.code)!, CNTRY: COUNTRY[s.country]!, CITY: s.city.toUpperCase(), VEND_GRP: s.category, APPR_DT: yyyymmdd(s.approvedSince), EMAIL: s.email })),
    },
    {
      system: 'erp', table: 'MATL', key: 'MATL_NO',
      columns: [['MATL_NO', 'string'], ['MATL_DESC', 'string'], ['MATL_GRP', 'string'], ['UOM', 'string'], ['LEAD_DAYS', 'integer'], ['CRIT_FLG', 'string'], ['STD_COST', 'number'], ['CURR', 'string']],
      rows: c.components.map((p) => ({
        MATL_NO: matl(p.part), MATL_DESC: p.name, MATL_GRP: p.category, UOM: p.uom === 'kit' ? 'KIT' : 'EA', LEAD_DAYS: p.leadTimeDays, CRIT_FLG: yn(p.critical),
        STD_COST: p.sources[0]!.basePrice, CURR: 'GBP',
      })),
    },
    {
      system: 'erp', table: 'SRC_LIST', key: 'SRC_ID',
      columns: [['SRC_ID', 'integer'], ['VEND_NO', 'string'], ['MATL_NO', 'string'], ['PREF_FLG', 'string'], ['SNGL_SRC', 'string'], ['LEAD_DAYS', 'integer'], ['LAST_PRC', 'number'], ['CURR', 'string'], ['APPR_DT', 'string']],
      rows: c.approved.map((a, i) => ({
        SRC_ID: i + 1, VEND_NO: vendorNo.get(a.supplier)!, MATL_NO: matl(a.part), PREF_FLG: yn(a.preferred), SNGL_SRC: yn(a.singleSource), LEAD_DAYS: a.leadTimeDays,
        LAST_PRC: a.latestUnitPrice, CURR: 'GBP', APPR_DT: yyyymmdd(a.approvedSince),
      })),
    },
    {
      system: 'erp', table: 'PO_ITEM', key: 'PO_NO',
      columns: [['PO_NO', 'string'], ['VEND_NO', 'string'], ['MATL_NO', 'string'], ['ORD_QTY', 'integer'], ['NET_PRC', 'number'], ['CURR', 'string'], ['NET_VAL', 'number'], ['ORD_DT', 'string'], ['DLV_DT', 'string'], ['STAT', 'string']],
      rows: c.purchaseOrders.map((p) => ({
        PO_NO: poNo.get(p.po)!, VEND_NO: vendorNo.get(p.supplier)!, MATL_NO: matl(p.part), ORD_QTY: p.quantity, NET_PRC: p.unitPrice, CURR: 'GBP', NET_VAL: p.orderValue,
        ORD_DT: yyyymmdd(p.orderedOn), DLV_DT: yyyymmdd(p.promisedOn), STAT: p.open ? 'O' : 'C',
      })),
    },
    {
      system: 'erp', table: 'GR_ITEM', key: 'GR_NO',
      columns: [['GR_NO', 'string'], ['PO_NO', 'string'], ['VEND_NO', 'string'], ['MATL_NO', 'string'], ['BATCH', 'string'], ['RCV_QTY', 'integer'], ['NET_PRC', 'number'], ['CURR', 'string'], ['GR_VAL', 'number'], ['DLV_DT', 'string'], ['RCV_DT', 'string'], ['DAYS_LATE', 'integer']],
      rows: c.deliveries.map((d) => ({
        GR_NO: grNo.get(d.id)!, PO_NO: poNo.get(d.po)!, VEND_NO: vendorNo.get(d.supplier)!, MATL_NO: matl(d.part), BATCH: d.lot, RCV_QTY: d.quantity, NET_PRC: d.unitPrice,
        CURR: 'GBP', GR_VAL: d.lineValue, DLV_DT: yyyymmdd(d.promisedOn), RCV_DT: yyyymmdd(d.receivedOn), DAYS_LATE: d.daysLate,
      })),
    },
    {
      system: 'quality', table: 'INSP_LOT', key: 'INSP_NO',
      columns: [['INSP_NO', 'string'], ['GR_NO', 'string'], ['BATCH', 'string'], ['MATL_NO', 'string'], ['VEND_NO', 'string'], ['INSP_DT', 'string'], ['SMPL_QTY', 'integer'], ['DEF_QTY', 'integer'], ['UD_CODE', 'string'], ['INSP_BY', 'string']],
      rows: c.inspections.map((i) => ({
        INSP_NO: `0100${i.id.slice(4)}`, GR_NO: grNo.get(i.delivery)!, BATCH: i.lot, MATL_NO: matl(i.part), VEND_NO: vendorNo.get(i.supplier)!, INSP_DT: yyyymmdd(i.inspectedOn),
        SMPL_QTY: i.sampleSize, DEF_QTY: i.defects, UD_CODE: DECISION[i.result], INSP_BY: i.inspector.replace('. ', '').toUpperCase(),
      })),
    },
    {
      system: 'quality', table: 'NCR', key: 'NCR_NO',
      columns: [['NCR_NO', 'string'], ['BATCH', 'string'], ['MATL_NO', 'string'], ['VEND_NO', 'string'], ['RAISED_DT', 'string'], ['DEF_TYPE', 'string'], ['SEV', 'string'], ['STAT', 'string'], ['QTY_AFF', 'integer'], ['DISP', 'string'], ['DESCR', 'string']],
      rows: c.ncrs.map((n) => ({
        NCR_NO: n.number, BATCH: n.lot, MATL_NO: matl(n.part), VEND_NO: vendorNo.get(n.supplier)!, RAISED_DT: yyyymmdd(n.raisedOn), DEF_TYPE: n.defectType,
        SEV: n.severity === 'critical' ? 'CRIT' : 'MAJ', STAT: n.open ? 'OPEN' : 'CLSD', QTY_AFF: n.quantityAffected, DISP: n.disposition, DESCR: n.description,
      })),
    },
    {
      system: 'production', table: 'ITEM', key: 'ITEM_NO',
      columns: [['ITEM_NO', 'string'], ['ITEM_DESC', 'string'], ['FAMILY', 'string'], ['LIST_PRC', 'number'], ['CURR', 'string']],
      rows: c.products.map((p) => ({ ITEM_NO: p.code, ITEM_DESC: p.name, FAMILY: p.family, LIST_PRC: p.listPrice, CURR: 'GBP' })),
    },
    {
      system: 'production', table: 'BOM', key: 'BOM_ID',
      columns: [['BOM_ID', 'integer'], ['ITEM_NO', 'string'], ['POS_NO', 'integer'], ['MATL_NO', 'string'], ['QTY_PER', 'integer']],
      rows: c.bom.map((b) => ({ BOM_ID: b.line, ITEM_NO: b.product, POS_NO: b.position, MATL_NO: matl(b.part), QTY_PER: b.quantityPer })),
    },
    {
      system: 'production', table: 'SERIAL', key: 'SER_NO',
      columns: [['SER_NO', 'string'], ['ITEM_NO', 'string'], ['WO_NO', 'string'], ['BUILD_DT', 'string'], ['CUST_NM', 'string'], ['SHIP_DT', 'string'], ['STAT', 'string']],
      rows: c.builds.map((b) => ({
        SER_NO: b.serial, ITEM_NO: b.product, WO_NO: b.workOrder.replace('WO-', '000'), BUILD_DT: yyyymmdd(b.builtOn), CUST_NM: b.customer, SHIP_DT: yyyymmdd(b.shippedOn),
        STAT: b.shippedOn === null ? 'WIP' : 'SHP',
      })),
    },
    {
      system: 'production', table: 'SER_COMP', key: 'TRACE_ID',
      columns: [['TRACE_ID', 'integer'], ['SER_NO', 'string'], ['MATL_NO', 'string'], ['BATCH', 'string'], ['QTY', 'integer']],
      rows: c.buildParts.map((p) => ({ TRACE_ID: p.trace, SER_NO: p.serial, MATL_NO: matl(p.part), BATCH: p.lot, QTY: p.quantity })),
    },
    {
      system: 'production', table: 'FAILCODE', key: 'FAIL_CD',
      columns: [['FAIL_CD', 'string'], ['FAIL_DESC', 'string']],
      rows: modes.map((m) => ({ FAIL_CD: failCode.get(m)!, FAIL_DESC: m })),
    },
    {
      system: 'production', table: 'RMA', key: 'RMA_NO',
      columns: [['RMA_NO', 'string'], ['SER_NO', 'string'], ['CUST_NM', 'string'], ['RET_DT', 'string'], ['FAIL_CD', 'string'], ['WARR_COST', 'number'], ['CURR', 'string'], ['STAT', 'string']],
      rows: c.returns.map((r) => ({
        RMA_NO: r.rma, SER_NO: r.serial, CUST_NM: r.customer, RET_DT: yyyymmdd(r.returnedOn), FAIL_CD: failCode.get(r.failureMode)!, WARR_COST: r.warrantyCost, CURR: 'GBP',
        STAT: r.underInvestigation ? 'INV' : 'CLSD',
      })),
    },
  ];
  const f = fieldName;
  return {
    name: 'legacy', tables,
    shows: (ref) => {
      switch (ref.kind) {
        case 'supplier': return [vendorName.get(ref.id)!, vendorNo.get(ref.id)!];
        case 'part': return [partName.get(ref.id)!, matl(ref.id)];
        case 'product': return [ref.id, c.products.find((p) => p.code === ref.id)!.name];
        case 'po': return [poNo.get(ref.id)!];
        // The code, or what a person said it means when Silo asked (accepted, rejected).
        case 'result': return [DECISION[ref.id], ref.id, ...({ pass: ['accepted', 'accept'], conditional: ['accepted with conditions', 'conditional acceptance'], fail: ['rejected', 'reject'] }[ref.id])];
        case 'failure': return [ref.id, failCode.get(ref.id) ?? ref.id];
        default: return [ref.id];
      }
    },
    codes: {
      'vendor.cntry': Object.fromEntries(Object.entries(COUNTRY).map(([name, code]) => [code, name])), 'matl.uom': { EA: 'each', KIT: 'kit' },
      'po_item.stat': { O: 'open', C: 'closed' }, 'insp_lot.ud_code': { A: 'accepted', C: 'accepted with conditions', R: 'rejected' },
      'ncr.sev': { CRIT: 'critical', MAJ: 'major' }, 'ncr.stat': { OPEN: 'open', CLSD: 'closed' }, 'serial.stat': { WIP: 'in progress', SHP: 'shipped' },
      'rma.stat': { INV: 'under investigation', CLSD: 'closed' },
    },
    understanding: understandingOf({
      supplier: ['erp', f('VENDOR'), f('VEND_NO')], part: ['erp', f('MATL'), f('MATL_NO')], po: ['erp', f('PO_ITEM'), f('PO_NO')],
      delivery: ['erp', f('GR_ITEM'), f('GR_NO')], lot: ['erp', f('GR_ITEM'), f('BATCH')], product: ['production', f('ITEM'), f('ITEM_NO')],
      build: ['production', f('SERIAL'), f('SER_NO')], failure: ['production', f('FAILCODE'), f('FAIL_CD')],
      holders: {
        supplier: [['erp', 'src_list', 'vend_no'], ['erp', 'po_item', 'vend_no'], ['erp', 'gr_item', 'vend_no'], ['quality', 'insp_lot', 'vend_no'], ['quality', 'ncr', 'vend_no']],
        part: [['erp', 'src_list', 'matl_no'], ['erp', 'po_item', 'matl_no'], ['erp', 'gr_item', 'matl_no'], ['quality', 'insp_lot', 'matl_no'], ['quality', 'ncr', 'matl_no'], ['production', 'bom', 'matl_no'], ['production', 'ser_comp', 'matl_no']],
        po: [['erp', 'gr_item', 'po_no']],
        delivery: [['quality', 'insp_lot', 'gr_no']],
        lot: [['quality', 'insp_lot', 'batch'], ['quality', 'ncr', 'batch'], ['production', 'ser_comp', 'batch']],
        product: [['production', 'bom', 'item_no'], ['production', 'serial', 'item_no']],
        build: [['production', 'ser_comp', 'ser_no'], ['production', 'rma', 'ser_no']],
        failure: [['production', 'rma', 'fail_cd']],
      },
    }, {
      titles: {
        vendor: ['vend_nm'], matl: ['matl_desc'], src_list: [], po_item: ['po_no'], gr_item: ['batch', 'gr_no'], insp_lot: ['insp_no', 'batch'], ncr: ['ncr_no'],
        item: ['item_desc', 'item_no'], bom: [], serial: ['ser_no'], ser_comp: [], failcode: ['fail_desc'], rma: ['rma_no'],
      },
      dates: [['vendor', 'appr_dt'], ['src_list', 'appr_dt'], ['po_item', 'ord_dt'], ['po_item', 'dlv_dt'], ['gr_item', 'dlv_dt'], ['gr_item', 'rcv_dt'], ['insp_lot', 'insp_dt'],
        ['ncr', 'raised_dt'], ['serial', 'build_dt'], ['serial', 'ship_dt'], ['rma', 'ret_dt']],
      money: [['matl', 'std_cost'], ['src_list', 'last_prc'], ['po_item', 'net_prc'], ['po_item', 'net_val'], ['gr_item', 'net_prc'], ['gr_item', 'gr_val'], ['item', 'list_prc'], ['rma', 'warr_cost']],
      flags: [['matl', 'crit_flg'], ['src_list', 'pref_flg'], ['src_list', 'sngl_src']],
    }),
  };
}

export type Place = [SystemKey, string, string];

/** The joins a person would draw: each holder of a key to the table it identifies; across systems where they differ. */
export function understandingOf(keys: Record<string, Place | Record<string, Place[]>> & { holders: Record<string, Place[]> }, rest: Omit<Understanding, 'joins'>): Understanding {
  const joins: Understanding['joins'] = [];
  for (const [entity, holders] of Object.entries(keys.holders)) {
    const to = keys[entity] as Place;
    for (const from of holders) joins.push({ from, to, across: from[0] !== to[0] });
  }
  return { joins, ...rest };
}
