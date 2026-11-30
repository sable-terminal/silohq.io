// IFC building models read (D356): an IFC2X3, IFC4 or IFC4X3 file (STEP, step.util.ts) read into
// its elements, each with its type, name, tag, where it is contained, its type object, and its
// property sets and quantities; and its geometry into triangle meshes in metres, for the canvas's
// 3D view. Pure: no I/O.
//
// Elements: every product with a placement (walls, slabs, doors, pumps, pipes, the site, its
// buildings and storeys, spaces), less openings and other features, ports and 2D annotation.
// Properties come from the element's property sets and its type's (the element's own winning),
// as "Set.Property"; quantities as "Quantities.Name", in the units the file states them.
//
// Geometry, from each element's Body representation (else its first 3D one), placed through its
// chain of local placements and scaled to metres by the file's length unit: extruded area solids
// over arbitrary profiles (polylines, indexed poly curves with arcs, composite and trimmed
// curves), with voids, and over parametric ones (rectangle, hollow rectangle, circle, hollow
// circle, ellipse, I, L, T and U shapes, composite and derived profiles); faceted breps, with
// voids; shell- and face-based surface models; triangulated and polygonal face sets; mapped items
// (a type's geometry placed at each occurrence); swept disk solids (pipes along a polyline); CSG
// blocks and cylinders. A boolean result is drawn as its first operand, so an opening is not cut
// from its wall: counted and said. Anything else (advanced breps, revolved solids, B-spline
// surfaces) is counted by type and not drawn. Spaces, openings and the site are not drawn. Colours
// are the file's surface styles where it has them, else by class.

import earcut from 'earcut';
import { enumOf, num, nums, plainValue, readStep, ref, refs, str, StepError, Typed, type StepFile, type StepInstance, type StepValue } from './step.util.ts';

export class IfcError extends Error {}

export type Vec3 = [number, number, number];
type Point2 = [number, number];
/** A 3x4 affine matrix, row-major: [r0c0, r0c1, r0c2, tx, r1c0, ..., r2c3]. */
export type Matrix = [number, number, number, number, number, number, number, number, number, number, number, number];
const IDENTITY: Matrix = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];

export interface IfcElement {
  id: number;
  globalId: string;
  /** Its class as IFC spells it (IfcWall), or as the file writes it where Silo does not know it. */
  type: string;
  name: string | null; description: string | null; objectType: string | null;
  /** An element's tag; a spatial element's long name. */
  tag: string | null; longName: string | null; predefinedType: string | null;
  spatial: boolean;
  /** What it is contained in or part of, by id, and the storey above it, by name. */
  containerId: number | null; storey: string | null;
  typeName: string | null;
  properties: Record<string, string | number | boolean | null>;
  quantities: Record<string, number>;
}

export interface IfcModel {
  schema: string;
  project: { globalId: string | null; name: string | null } | null;
  lengthUnit: { name: string; metres: number };
  elements: IfcElement[];
  originatingSystem: string;
}

// ----------------------------------------------------------------------------- telling an IFC apart

/** Whether the bytes are a STEP file whose schema is IFC. */
export function isIfc(bytes: Buffer): boolean {
  const head = bytes.subarray(0, 4096).toString('latin1');
  return /^\s*ISO-10303-21\s*;/.test(head.replace(/^﻿/, '')) && /FILE_SCHEMA\s*\(\s*\(\s*'IFC/i.test(head);
}

// ----------------------------------------------------------------------------- class names

const NAMES = `IfcActuator IfcAirTerminal IfcAirTerminalBox IfcAirToAirHeatRecovery IfcAlarm IfcAlignment IfcAudioVisualAppliance IfcBeam IfcBeamStandardCase
IfcBearing IfcBoiler IfcBorehole IfcBridge IfcBridgePart IfcBuilding IfcBuildingElementPart IfcBuildingElementProxy IfcBuildingStorey IfcBuiltElement IfcBurner
IfcCableCarrierFitting IfcCableCarrierSegment IfcCableFitting IfcCableSegment IfcCaissonFoundation IfcChiller IfcChimney IfcCivilElement IfcCoil IfcColumn
IfcColumnStandardCase IfcCommunicationsAppliance IfcCompressor IfcCondenser IfcController IfcConveyorSegment IfcCooledBeam IfcCoolingTower IfcCourse IfcCovering
IfcCurtainWall IfcDamper IfcDeepFoundation IfcDiscreteAccessory IfcDistributionBoard IfcDistributionChamberElement IfcDistributionControlElement IfcDistributionElement
IfcDistributionFlowElement IfcDoor IfcDoorStandardCase IfcDuctFitting IfcDuctSegment IfcDuctSilencer IfcEarthworksCut IfcEarthworksFill IfcElectricAppliance
IfcElectricDistributionBoard IfcElectricDistributionPoint IfcElectricFlowStorageDevice IfcElectricFlowTreatmentDevice IfcElectricGenerator IfcElectricMotor
IfcElectricTimeControl IfcElectricalElement IfcElementAssembly IfcEnergyConversionDevice IfcEngine IfcEquipmentElement IfcEvaporativeCooler IfcEvaporator IfcFacility
IfcFacilityPart IfcFan IfcFastener IfcFilter IfcFireSuppressionTerminal IfcFlowController IfcFlowFitting IfcFlowInstrument IfcFlowMeter IfcFlowMovingDevice
IfcFlowSegment IfcFlowStorageDevice IfcFlowTerminal IfcFlowTreatmentDevice IfcFooting IfcFurnishingElement IfcFurniture IfcGeographicElement IfcGeotechnicalStratum
IfcGrid IfcHeatExchanger IfcHumidifier IfcInterceptor IfcJunctionBox IfcKerb IfcLamp IfcLightFixture IfcLiquidTerminal IfcMarineFacility IfcMechanicalFastener
IfcMedicalDevice IfcMember IfcMemberStandardCase IfcMobileTelecommunicationsAppliance IfcMotorConnection IfcOpeningElement IfcOutlet IfcPavement IfcPile
IfcPipeFitting IfcPipeSegment IfcPlate IfcPlateStandardCase IfcProtectiveDevice IfcProtectiveDeviceTrippingUnit IfcProxy IfcPump IfcRail IfcRailing IfcRailway
IfcRamp IfcRampFlight IfcReinforcingBar IfcReinforcingMesh IfcRoad IfcRoof IfcSanitaryTerminal IfcSensor IfcShadingDevice IfcSign IfcSignal IfcSite IfcSlab
IfcSlabElementedCase IfcSlabStandardCase IfcSolarDevice IfcSpace IfcSpaceHeater IfcSpatialZone IfcStackTerminal IfcStair IfcStairFlight IfcSwitchingDevice
IfcSystemFurnitureElement IfcTank IfcTendon IfcTrackElement IfcTransformer IfcTransportElement IfcTubeBundle IfcUnitaryControlElement IfcUnitaryEquipment IfcValve
IfcVibrationIsolator IfcVirtualElement IfcWall IfcWallElementedCase IfcWallStandardCase IfcWasteTerminal IfcWindow IfcWindowStandardCase`.split(/\s+/);
const CASED = new Map(NAMES.map((n) => [n.toUpperCase(), n]));
export const ifcName = (type: string): string => CASED.get(type) ?? type;

const SPATIAL = new Set(['IFCSITE', 'IFCBUILDING', 'IFCBUILDINGSTOREY', 'IFCSPACE', 'IFCSPATIALZONE', 'IFCFACILITY', 'IFCFACILITYPART', 'IFCBRIDGE', 'IFCBRIDGEPART',
  'IFCROAD', 'IFCRAILWAY', 'IFCMARINEFACILITY', 'IFCEXTERNALSPATIALELEMENT']);
/** Classes with a GlobalId and a reference where a product has its placement, that are not products. */
const NOT_PRODUCTS = new Set(['IFCACTOR', 'IFCOCCUPANT', 'IFCPROJECT', 'IFCPROJECTLIBRARY', 'IFCPROPERTYSET', 'IFCELEMENTQUANTITY', 'IFCPROPERTYSETTEMPLATE',
  'IFCDISTRIBUTIONPORT', 'IFCPORT', 'IFCPERMIT', 'IFCCOSTSCHEDULE', 'IFCWORKPLAN', 'IFCWORKSCHEDULE', 'IFCASSET', 'IFCINVENTORY', 'IFCSTRUCTURALANALYSISMODEL']);
/** Products listed but never drawn. */
const FEATURES = new Set(['IFCOPENINGELEMENT', 'IFCOPENINGSTANDARDCASE', 'IFCVOIDINGFEATURE', 'IFCPROJECTIONELEMENT', 'IFCSURFACEFEATURE']);
const UNDRAWN = new Set([...FEATURES, 'IFCSPACE', 'IFCSITE', 'IFCANNOTATION', 'IFCGRID', 'IFCSPATIALZONE', 'IFCEXTERNALSPATIALELEMENT', 'IFCVIRTUALELEMENT']);

function isProduct(i: StepInstance): boolean {
  if (i.type.startsWith('IFCREL') || NOT_PRODUCTS.has(i.type) || i.type.endsWith('TYPE') || i.type.endsWith('STYLE')) return false;
  const [globalId, , , , , placement, representation] = i.args;
  if (typeof globalId !== 'string' || globalId.length !== 22) return false;
  const isRef = (v: StepValue | undefined) => v === null || v === undefined || ref(v) !== undefined;
  // A product has its placement or its shape (a spatial element may have neither yet).
  return i.args.length >= 7 && isRef(placement) && isRef(representation) && (ref(placement) !== undefined || ref(representation) !== undefined || SPATIAL.has(i.type));
}

// ----------------------------------------------------------------------------- units

const PREFIX: Readonly<Record<string, number>> = { EXA: 1e18, PETA: 1e15, TERA: 1e12, GIGA: 1e9, MEGA: 1e6, KILO: 1e3, HECTO: 1e2, DECA: 1e1, DECI: 1e-1, CENTI: 1e-2, MILLI: 1e-3, MICRO: 1e-6, NANO: 1e-9 };

function unitScale(step: StepFile, unitId: number | undefined, depth = 0): { name: string; factor: number } | undefined {
  const u = unitId === undefined ? undefined : step.get(unitId);
  if (u === undefined || depth > 4) return undefined;
  if (u.type === 'IFCSIUNIT') {
    const prefix = enumOf(u.args[2]);
    const name = enumOf(u.args[3]) ?? '';
    return { name: `${prefix ?? ''}${name}`.toLowerCase(), factor: prefix === undefined ? 1 : PREFIX[prefix] ?? 1 };
  }
  if (u.type === 'IFCCONVERSIONBASEDUNIT' || u.type === 'IFCCONVERSIONBASEDUNITWITHOFFSET') {
    const measure = step.get(ref(u.args[3]) ?? -1);
    if (measure === undefined) return undefined;
    const value = num(measure.args[0]) ?? 1;
    const base = unitScale(step, ref(measure.args[1]), depth + 1);
    return { name: (str(u.args[2]) ?? 'unit').toLowerCase(), factor: value * (base?.factor ?? 1) };
  }
  return undefined;
}

function units(step: StepFile): { length: { name: string; metres: number }; angle: number } {
  let length = { name: 'metre', metres: 1 };
  let angle = 1;
  for (const id of step.ofType('IFCUNITASSIGNMENT')) {
    for (const unitId of refs(step.get(id)!.args[0])) {
      const u = step.get(unitId);
      if (u === undefined) continue;
      const kind = enumOf(u.type === 'IFCSIUNIT' ? u.args[1] : u.args[1]);
      if (kind === 'LENGTHUNIT') { const s = unitScale(step, unitId); if (s !== undefined) length = { name: s.name, metres: s.factor }; }
      if (kind === 'PLANEANGLEUNIT') { const s = unitScale(step, unitId); if (s !== undefined) angle = s.factor; }
    }
    break;
  }
  return { length, angle };
}

// ----------------------------------------------------------------------------- the model

export function readIfc(bytes: Buffer): { step: StepFile; model: IfcModel } {
  let step: StepFile;
  try {
    step = readStep(bytes.toString('latin1'));
  } catch (error) {
    if (error instanceof StepError) throw new IfcError(error.message);
    throw error;
  }
  const schema = step.header.schemas[0] ?? '';
  if (!schema.startsWith('IFC')) throw new IfcError(`the file's schema is ${schema || 'not named'}, not IFC`);
  try {
    return { step, model: modelOf(step, schema) };
  } catch (error) {
    if (error instanceof StepError) throw new IfcError(error.message);
    throw error;
  }
}

function modelOf(step: StepFile, schema: string): IfcModel {
  const { length } = units(step);
  const projectId = step.ofType('IFCPROJECT')[0];
  const project = projectId === undefined ? null : { globalId: str(step.get(projectId)!.args[0]) ?? null, name: str(step.get(projectId)!.args[2]) ?? null };

  // Relations: containment, aggregation, types, property definitions.
  const container = new Map<number, number>();
  for (const id of step.ofType('IFCRELCONTAINEDINSPATIALSTRUCTURE')) {
    const r = step.get(id)!;
    const structure = ref(r.args[5]);
    if (structure !== undefined) for (const e of refs(r.args[4])) container.set(e, structure);
  }
  for (const id of [...step.ofType('IFCRELAGGREGATES'), ...step.ofType('IFCRELNESTS')]) {
    const r = step.get(id)!;
    const whole = ref(r.args[4]);
    if (whole !== undefined) for (const part of refs(r.args[5])) if (!container.has(part)) container.set(part, whole);
  }
  const typeOf = new Map<number, number>();
  for (const id of step.ofType('IFCRELDEFINESBYTYPE')) {
    const r = step.get(id)!;
    const t = ref(r.args[5]);
    if (t !== undefined) for (const e of refs(r.args[4])) typeOf.set(e, t);
  }
  const definitions = new Map<number, number[]>();
  for (const id of step.ofType('IFCRELDEFINESBYPROPERTIES')) {
    const r = step.get(id)!;
    const d = ref(r.args[5]);
    if (d === undefined) continue;
    for (const e of refs(r.args[4])) { const list = definitions.get(e) ?? []; list.push(d); definitions.set(e, list); }
  }

  const readDefinition = (id: number, properties: IfcElement['properties'], quantities: IfcElement['quantities']) => {
    const d = step.get(id);
    if (d === undefined) return;
    const setName = str(d.args[2]) ?? 'Properties';
    if (d.type === 'IFCPROPERTYSET') {
      for (const p of refs(d.args[4])) {
        const prop = step.get(p);
        if (prop === undefined) continue;
        const name = str(prop.args[0]);
        if (name === undefined) continue;
        let value: string | number | boolean | null = null;
        if (prop.type === 'IFCPROPERTYSINGLEVALUE') value = plainValue(prop.args[2]);
        else if (prop.type === 'IFCPROPERTYENUMERATEDVALUE' || prop.type === 'IFCPROPERTYLISTVALUE') value = plainValue(prop.args[2]);
        else if (prop.type === 'IFCPROPERTYBOUNDEDVALUE') {
          const [upper, lower] = [plainValue(prop.args[2]), plainValue(prop.args[3])];
          value = upper === null && lower === null ? null : `${lower ?? ''}..${upper ?? ''}`;
        } else continue;
        properties[`${setName}.${name}`] = value;
      }
    } else if (d.type === 'IFCELEMENTQUANTITY') {
      for (const q of refs(d.args[5])) {
        const quantity = step.get(q);
        if (quantity === undefined || !quantity.type.startsWith('IFCQUANTITY')) continue;
        const name = str(quantity.args[0]);
        const value = num(quantity.args[3]);
        if (name !== undefined && value !== undefined) quantities[`${setName}.${name}`] = value;
      }
    }
  };

  const elements: IfcElement[] = [];
  const byId = new Map<number, IfcElement>();
  // Only what begins with a GlobalId is parsed to see whether it is a product: geometry is left as it is.
  const rooted = /^[A-Z0-9_]+\s*\(\s*'[0-9A-Za-z_$]{22}'/;
  for (const id of step.ids) {
    const type = step.typeOf(id)!;
    if (type.startsWith('IFCREL') || type.startsWith('IFCPROPERTY') || !rooted.test(step.text(id)!.slice(0, 64))) continue;
    const i = step.get(id)!;
    if (!isProduct(i)) continue;
    const spatial = SPATIAL.has(type);
    const properties: IfcElement['properties'] = {};
    const quantities: IfcElement['quantities'] = {};
    const t = typeOf.get(id);
    const typeObject = t === undefined ? undefined : step.get(t);
    // The type's property sets first, so the element's own win.
    if (typeObject !== undefined) for (const d of refs(typeObject.args[5])) readDefinition(d, properties, quantities);
    for (const d of definitions.get(id) ?? []) readDefinition(d, properties, quantities);
    const predefined = i.args.slice(8).map(enumOf).find((e) => e !== undefined && e !== 'T' && e !== 'F' && e !== 'NOTDEFINED');
    const element: IfcElement = {
      id, globalId: str(i.args[0])!, type: ifcName(type), name: str(i.args[2]) ?? null, description: str(i.args[3]) ?? null, objectType: str(i.args[4]) ?? null,
      tag: spatial ? null : str(i.args[7]) ?? null, longName: spatial ? str(i.args[7]) ?? null : null, predefinedType: predefined ?? null, spatial,
      containerId: container.get(id) ?? null, storey: null, typeName: typeObject === undefined ? null : str(typeObject.args[2]) ?? null, properties, quantities,
    };
    elements.push(element);
    byId.set(id, element);
  }
  for (const e of elements) {
    let at = e.containerId;
    for (let depth = 0; at !== null && depth < 32; depth++) {
      const parent = byId.get(at);
      if (parent === undefined) break;
      if (parent.type === 'IfcBuildingStorey') { e.storey = parent.name; break; }
      at = parent.containerId;
    }
  }
  return { schema, project, lengthUnit: length, elements, originatingSystem: step.header.originatingSystem };
}

/** The elements as a table, a row each, as Import reads a CSV (features left out). */
export function ifcTable(model: IfcModel): { header: string[]; rows: Record<string, string>[] } {
  const listed = model.elements.filter((e) => !FEATURES.has(e.type.toUpperCase()));
  const byId = new Map(model.elements.map((e) => [e.id, e]));
  const base = ['global_id', 'ifc_type', 'name', 'description', 'object_type', 'tag', 'long_name', 'predefined_type', 'storey', 'container', 'type_name'];
  const extra: string[] = [];
  const seen = new Set(base);
  for (const e of listed) for (const k of [...Object.keys(e.properties), ...Object.keys(e.quantities)]) if (!seen.has(k)) { seen.add(k); extra.push(k); }
  const text = (v: string | number | boolean | null | undefined) => (v === null || v === undefined ? '' : String(v));
  return {
    header: [...base, ...extra],
    rows: listed.map((e) => {
      const row: Record<string, string> = {
        global_id: e.globalId, ifc_type: e.type, name: text(e.name), description: text(e.description), object_type: text(e.objectType), tag: text(e.tag),
        long_name: text(e.longName), predefined_type: text(e.predefinedType), storey: text(e.storey),
        container: e.containerId === null ? '' : text(byId.get(e.containerId)?.globalId), type_name: text(e.typeName),
      };
      for (const k of extra) row[k] = text(e.properties[k] ?? e.quantities[k]);
      return row;
    }),
  };
}

// ----------------------------------------------------------------------------- geometry

export interface IfcPrimitive { positions: number[]; indices: number[]; colour: [number, number, number, number] }
export interface IfcMesh { element: IfcElement; primitives: IfcPrimitive[] }

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const normalise = (v: Vec3): Vec3 => { const n = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / n, v[1] / n, v[2] / n]; };

export function multiply(b: Matrix, a: Matrix): Matrix {
  const out = new Array<number>(12) as Matrix;
  for (let r = 0; r < 3; r++) for (let c = 0; c < 4; c++) out[r * 4 + c] = b[r * 4]! * a[c]! + b[r * 4 + 1]! * a[4 + c]! + b[r * 4 + 2]! * a[8 + c]! + (c === 3 ? b[r * 4 + 3]! : 0);
  return out;
}
export const transform = (m: Matrix, p: Vec3): Vec3 => [
  m[0] * p[0] + m[1] * p[1] + m[2] * p[2] + m[3], m[4] * p[0] + m[5] * p[1] + m[6] * p[2] + m[7], m[8] * p[0] + m[9] * p[1] + m[10] * p[2] + m[11],
];
const translation = (v: Vec3): Matrix => [1, 0, 0, v[0], 0, 1, 0, v[1], 0, 0, 1, v[2]];
/** The matrix of axes x, y, z (columns) at an origin. */
const axes = (x: Vec3, y: Vec3, z: Vec3, o: Vec3): Matrix => [x[0], y[0], z[0], o[0], x[1], y[1], z[1], o[1], x[2], y[2], z[2], o[2]];

const COLOURS: Readonly<Record<string, [number, number, number, number]>> = {
  IFCWALL: [0.86, 0.85, 0.82, 1], IFCWALLSTANDARDCASE: [0.86, 0.85, 0.82, 1], IFCSLAB: [0.7, 0.7, 0.7, 1], IFCROOF: [0.62, 0.36, 0.3, 1],
  IFCCOLUMN: [0.72, 0.72, 0.74, 1], IFCBEAM: [0.72, 0.72, 0.74, 1], IFCMEMBER: [0.72, 0.72, 0.74, 1], IFCPLATE: [0.72, 0.72, 0.74, 1],
  IFCWINDOW: [0.6, 0.75, 0.9, 0.4], IFCDOOR: [0.6, 0.45, 0.3, 1], IFCCURTAINWALL: [0.6, 0.75, 0.9, 0.4], IFCSTAIR: [0.75, 0.73, 0.7, 1], IFCRAILING: [0.5, 0.5, 0.52, 1],
  IFCFURNISHINGELEMENT: [0.78, 0.66, 0.5, 1], IFCFURNITURE: [0.78, 0.66, 0.5, 1], IFCCOVERING: [0.8, 0.78, 0.74, 1],
};
const FLOW = [0.36, 0.56, 0.78, 1] as [number, number, number, number];
const DEFAULT = [0.8, 0.8, 0.8, 1] as [number, number, number, number];
const colourOfClass = (type: string): [number, number, number, number] => COLOURS[type]
  ?? (/^IFC(PIPE|DUCT|FLOW|PUMP|VALVE|FAN|TANK|BOILER|CHILLER|AIRTERMINAL|CABLE|ELECTRIC|SANITARY|LIGHT|LAMP|DISTRIBUTION)/.test(type) ? FLOW : DEFAULT);

export interface IfcGeometry {
  meshes: IfcMesh[];
  notDrawn: Record<string, number>;
  /** Boolean results drawn as their first operand; openings (voids relations) on drawn elements, not cut. */
  booleansUncut: number; openingsUncut: number;
  /** Elements that would be drawn and have no body Silo can draw. */
  elementsWithout: number;
}

export function ifcMeshes(step: StepFile, model: IfcModel): IfcGeometry {
  const { length, angle } = units(step);
  const scale = length.metres;
  const notDrawn: Record<string, number> = {};
  let booleansUncut = 0;
  const skip = (type: string) => { notDrawn[type] = (notDrawn[type] ?? 0) + 1; };
  const get = (id: number | undefined) => (id === undefined ? undefined : step.get(id));

  // Surface styles: a representation item's colour.
  const styled = new Map<number, [number, number, number, number]>();
  const colourOfStyle = (styleId: number, depth = 0): [number, number, number, number] | undefined => {
    const s = get(styleId);
    if (s === undefined || depth > 4) return undefined;
    if (s.type === 'IFCPRESENTATIONSTYLEASSIGNMENT') { for (const x of refs(s.args[0])) { const c = colourOfStyle(x, depth + 1); if (c) return c; } return undefined; }
    if (s.type === 'IFCSURFACESTYLE') { for (const x of refs(s.args[2])) { const c = colourOfStyle(x, depth + 1); if (c) return c; } return undefined; }
    if (s.type === 'IFCSURFACESTYLESHADING' || s.type === 'IFCSURFACESTYLERENDERING') {
      const rgb = get(ref(s.args[0]));
      if (rgb === undefined || rgb.type !== 'IFCCOLOURRGB') return undefined;
      const transparency = num(s.args[1]) ?? 0;
      return [num(rgb.args[1]) ?? 0.8, num(rgb.args[2]) ?? 0.8, num(rgb.args[3]) ?? 0.8, 1 - Math.max(0, Math.min(1, transparency))];
    }
    return undefined;
  };
  for (const id of step.ofType('IFCSTYLEDITEM')) {
    const s = step.get(id)!;
    const item = ref(s.args[0]);
    if (item === undefined) continue;
    for (const st of refs(s.args[1])) { const c = colourOfStyle(st); if (c !== undefined) { styled.set(item, c); break; } }
  }

  const point = (id: number | undefined): Vec3 => { const p = get(id); const c = p === undefined ? [] : nums(p.args[0]); return [c[0] ?? 0, c[1] ?? 0, c[2] ?? 0]; };
  const direction = (id: number | undefined, fallback: Vec3): Vec3 => { const d = get(id); if (d === undefined) return fallback; const c = nums(d.args[0]); return normalise([c[0] ?? 0, c[1] ?? 0, c[2] ?? 0]); };

  /** An Axis2Placement (2D or 3D) as a matrix. */
  const placementOf = (id: number | undefined): Matrix => {
    const p = get(id);
    if (p === undefined) return IDENTITY;
    const o = point(ref(p.args[0]));
    if (p.type === 'IFCAXIS2PLACEMENT2D') {
      const x = direction(ref(p.args[1]), [1, 0, 0]);
      const x2: Vec3 = normalise([x[0], x[1], 0]);
      return axes(x2, [-x2[1], x2[0], 0], [0, 0, 1], o);
    }
    if (p.type !== 'IFCAXIS2PLACEMENT3D') return translation(o);
    const z = direction(ref(p.args[1]), [0, 0, 1]);
    let x = direction(ref(p.args[2]), Math.abs(z[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0]);
    // The X axis made orthogonal to Z.
    x = normalise(sub(x, z.map((v) => v * dot(x, z)) as Vec3));
    if (Math.hypot(...x) < 1e-9) x = normalise(cross(Math.abs(z[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0], z));
    return axes(x, cross(z, x), z, o);
  };
  const local = new Map<number, Matrix>();
  const objectPlacement = (id: number | undefined, depth = 0): Matrix => {
    if (id === undefined || depth > 64) return IDENTITY;
    const hit = local.get(id);
    if (hit !== undefined) return hit;
    const p = get(id)!;
    let m = IDENTITY;
    if (p?.type === 'IFCLOCALPLACEMENT') m = multiply(objectPlacement(ref(p.args[0]), depth + 1), placementOf(ref(p.args[1])));
    else if (p !== undefined) skip(p.type);
    local.set(id, m);
    return m;
  };
  const operator = (id: number | undefined): Matrix => {
    const t = get(id);
    if (t === undefined) return IDENTITY;
    const o = point(ref(t.args[2]));
    const s = num(t.args[3]) ?? 1;
    const nonUniform = t.type === 'IFCCARTESIANTRANSFORMATIONOPERATOR3DNONUNIFORM';
    const [s2, s3] = nonUniform ? [num(t.args[5]) ?? s, num(t.args[6]) ?? s] : [s, s];
    const z = t.type.includes('3D') ? direction(ref(t.args[4]), [0, 0, 1]) : [0, 0, 1] as Vec3;
    let x = direction(ref(t.args[0]), Math.abs(z[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]);
    x = normalise(sub(x, z.map((v) => v * dot(x, z)) as Vec3));
    const y = cross(z, x);
    return axes(x.map((v) => v * s) as Vec3, y.map((v) => v * s2) as Vec3, z.map((v) => v * s3) as Vec3, o);
  };

  // ------------------------------------------------------------ curves and profiles (2D, in their own plane)
  const arcThrough = (a: Point2, b: Point2, c: Point2): Point2[] => {
    const d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]));
    if (Math.abs(d) < 1e-12) return [a, b, c];
    const ux = ((a[0] ** 2 + a[1] ** 2) * (b[1] - c[1]) + (b[0] ** 2 + b[1] ** 2) * (c[1] - a[1]) + (c[0] ** 2 + c[1] ** 2) * (a[1] - b[1])) / d;
    const uy = ((a[0] ** 2 + a[1] ** 2) * (c[0] - b[0]) + (b[0] ** 2 + b[1] ** 2) * (a[0] - c[0]) + (c[0] ** 2 + c[1] ** 2) * (b[0] - a[0])) / d;
    const r = Math.hypot(a[0] - ux, a[1] - uy);
    const ang = (p: Point2) => Math.atan2(p[1] - uy, p[0] - ux);
    const [a0, a1, a2] = [ang(a), ang(b), ang(c)];
    const ccw = (x: number) => ((x % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
    let sweep = ccw(a2 - a0);
    if (ccw(a1 - a0) > sweep) sweep -= 2 * Math.PI;
    const steps = Math.max(2, Math.ceil(Math.abs(sweep) / (Math.PI / 18)));
    return Array.from({ length: steps + 1 }, (_, i) => [ux + r * Math.cos(a0 + (sweep * i) / steps), uy + r * Math.sin(a0 + (sweep * i) / steps)] as Point2);
  };
  const circlePoints = (cx: number, cy: number, rx: number, ry: number, from = 0, sweep = 2 * Math.PI, closed = true): Point2[] => {
    const steps = Math.max(8, Math.ceil(Math.abs(sweep) / (Math.PI / 18)));
    return Array.from({ length: closed ? steps : steps + 1 }, (_, i) => [cx + rx * Math.cos(from + (sweep * i) / steps), cy + ry * Math.sin(from + (sweep * i) / steps)] as Point2);
  };
  const flat = (m: Matrix, pts: Point2[]): Point2[] => pts.map(([x, y]) => { const p = transform(m, [x, y, 0]); return [p[0], p[1]] as Point2; });
  const curve = (id: number | undefined, depth = 0): Point2[] | undefined => {
    const c = get(id);
    if (c === undefined || depth > 8) return undefined;
    switch (c.type) {
      case 'IFCPOLYLINE': return refs(c.args[0]).map((p) => { const v = point(p); return [v[0], v[1]] as Point2; });
      case 'IFCINDEXEDPOLYCURVE': {
        const list = get(ref(c.args[0]));
        const coords = (Array.isArray(list?.args[0]) ? list!.args[0] : []).map((p) => nums(p as StepValue)) as number[][];
        const at = (i: number): Point2 => [coords[i - 1]?.[0] ?? 0, coords[i - 1]?.[1] ?? 0];
        const segments = c.args[1];
        if (!Array.isArray(segments)) return coords.map((p) => [p[0] ?? 0, p[1] ?? 0] as Point2);
        const out: Point2[] = [];
        for (const s of segments) {
          if (!(s instanceof Typed)) continue;
          const idx = nums(Array.isArray(s.value) ? s.value : [s.value]);
          const part = s.type === 'IFCARCINDEX' && idx.length === 3 ? arcThrough(at(idx[0]!), at(idx[1]!), at(idx[2]!)) : idx.map(at);
          out.push(...(out.length > 0 ? part.slice(1) : part));
        }
        return out;
      }
      case 'IFCCIRCLE': {
        const m = placementOf(ref(c.args[0]));
        const r = num(c.args[1]) ?? 0;
        return flat(m, circlePoints(0, 0, r, r));
      }
      case 'IFCELLIPSE': {
        const m = placementOf(ref(c.args[0]));
        return flat(m, circlePoints(0, 0, num(c.args[1]) ?? 0, num(c.args[2]) ?? 0));
      }
      case 'IFCTRIMMEDCURVE': {
        const basis = get(ref(c.args[0]));
        if (basis === undefined) return undefined;
        const trim = (v: StepValue | undefined): { angle?: number; point?: Point2 } => {
          for (const t of Array.isArray(v) ? v : []) {
            if (t instanceof Typed && t.type === 'IFCPARAMETERVALUE') return { angle: (num(t.value) ?? 0) * angle };
            const p = ref(t);
            if (p !== undefined) { const q = point(p); return { point: [q[0], q[1]] }; }
          }
          return {};
        };
        const sense = enumOf(c.args[3]) !== 'F';
        if (basis.type === 'IFCLINE') {
          const [t1, t2] = [trim(c.args[1]), trim(c.args[2])];
          return t1.point !== undefined && t2.point !== undefined ? [t1.point, t2.point] : undefined;
        }
        if (basis.type !== 'IFCCIRCLE' && basis.type !== 'IFCELLIPSE') { skip(basis.type); return undefined; }
        const m = placementOf(ref(basis.args[0]));
        const [rx, ry] = basis.type === 'IFCCIRCLE' ? [num(basis.args[1]) ?? 0, num(basis.args[1]) ?? 0] : [num(basis.args[1]) ?? 0, num(basis.args[2]) ?? 0];
        const inverseAngle = (p: Point2) => {
          // The point's angle about the curve's own centre, in its own axes.
          const o: Vec3 = [m[3], m[7], m[11]];
          const d: Vec3 = [p[0] - o[0], p[1] - o[1], 0];
          return Math.atan2(dot(d, [m[1], m[5], m[9]]) / ry, dot(d, [m[0], m[4], m[8]]) / rx);
        };
        const [t1, t2] = [trim(c.args[1]), trim(c.args[2])];
        const a1 = t1.angle ?? (t1.point === undefined ? 0 : inverseAngle(t1.point));
        const a2 = t2.angle ?? (t2.point === undefined ? 2 * Math.PI : inverseAngle(t2.point));
        let sweep = sense ? a2 - a1 : a1 - a2;
        while (sweep <= 0) sweep += 2 * Math.PI;
        return flat(m, circlePoints(0, 0, rx, ry, a1, sense ? sweep : -sweep, false));
      }
      case 'IFCCOMPOSITECURVE': {
        const out: Point2[] = [];
        for (const s of refs(c.args[0])) {
          const segment = get(s);
          if (segment === undefined) continue;
          let part = curve(ref(segment.args[2]), depth + 1) ?? [];
          if (enumOf(segment.args[1]) === 'F') part = [...part].reverse();
          out.push(...(out.length > 0 ? part.slice(1) : part));
        }
        return out;
      }
      default:
        skip(c.type);
        return undefined;
    }
  };
  type Profile = { outer: Point2[]; holes: Point2[][] };
  const closed = (pts: Point2[]): Point2[] => {
    const out = pts.length > 1 && Math.hypot(pts[0]![0] - pts.at(-1)![0], pts[0]![1] - pts.at(-1)![1]) < 1e-9 ? pts.slice(0, -1) : pts;
    return out;
  };
  const rect = (w: number, h: number): Point2[] => [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]];
  const profiles = (id: number | undefined, depth = 0): Profile[] => {
    const p = get(id);
    if (p === undefined || depth > 8) return [];
    const at = (pts: Point2[]) => flat(placementOf(ref(p.args[2])), pts);
    const n = (i: number) => num(p.args[i]) ?? 0;
    switch (p.type) {
      case 'IFCARBITRARYCLOSEDPROFILEDEF': { const o = curve(ref(p.args[2])); return o === undefined ? [] : [{ outer: closed(o), holes: [] }]; }
      case 'IFCARBITRARYPROFILEDEFWITHVOIDS': {
        const o = curve(ref(p.args[2]));
        return o === undefined ? [] : [{ outer: closed(o), holes: refs(p.args[3]).flatMap((h) => { const c = curve(h); return c === undefined ? [] : [closed(c)]; }) }];
      }
      case 'IFCRECTANGLEPROFILEDEF': case 'IFCROUNDEDRECTANGLEPROFILEDEF': return [{ outer: at(rect(n(3), n(4))), holes: [] }];
      case 'IFCRECTANGLEHOLLOWPROFILEDEF': return [{ outer: at(rect(n(3), n(4))), holes: [at(rect(n(3) - 2 * n(5), n(4) - 2 * n(5)))] }];
      case 'IFCCIRCLEPROFILEDEF': return [{ outer: at(circlePoints(0, 0, n(3), n(3))), holes: [] }];
      case 'IFCCIRCLEHOLLOWPROFILEDEF': return [{ outer: at(circlePoints(0, 0, n(3), n(3))), holes: [at(circlePoints(0, 0, n(3) - n(4), n(3) - n(4)))] }];
      case 'IFCELLIPSEPROFILEDEF': return [{ outer: at(circlePoints(0, 0, n(3), n(4))), holes: [] }];
      case 'IFCISHAPEPROFILEDEF': case 'IFCASYMMETRICISHAPEPROFILEDEF': {
        const [w, d, web, flange] = [n(3), n(4), n(5), n(6)];
        return [{ outer: at([[-w / 2, -d / 2], [w / 2, -d / 2], [w / 2, -d / 2 + flange], [web / 2, -d / 2 + flange], [web / 2, d / 2 - flange], [w / 2, d / 2 - flange],
          [w / 2, d / 2], [-w / 2, d / 2], [-w / 2, d / 2 - flange], [-web / 2, d / 2 - flange], [-web / 2, -d / 2 + flange], [-w / 2, -d / 2 + flange]]), holes: [] }];
      }
      case 'IFCLSHAPEPROFILEDEF': {
        const [d, w, t] = [n(3), num(p.args[4]) ?? n(3), n(5)];
        return [{ outer: at([[-w / 2, -d / 2], [w / 2, -d / 2], [w / 2, -d / 2 + t], [-w / 2 + t, -d / 2 + t], [-w / 2 + t, d / 2], [-w / 2, d / 2]]), holes: [] }];
      }
      case 'IFCTSHAPEPROFILEDEF': {
        const [d, w, web, flange] = [n(3), n(4), n(5), n(6)];
        return [{ outer: at([[-web / 2, -d / 2], [web / 2, -d / 2], [web / 2, d / 2 - flange], [w / 2, d / 2 - flange], [w / 2, d / 2], [-w / 2, d / 2], [-w / 2, d / 2 - flange], [-web / 2, d / 2 - flange]]), holes: [] }];
      }
      case 'IFCUSHAPEPROFILEDEF': {
        const [d, w, web, flange] = [n(3), n(4), n(5), n(6)];
        return [{ outer: at([[-w / 2, -d / 2], [w / 2, -d / 2], [w / 2, -d / 2 + flange], [-w / 2 + web, -d / 2 + flange], [-w / 2 + web, d / 2 - flange], [w / 2, d / 2 - flange], [w / 2, d / 2], [-w / 2, d / 2]]), holes: [] }];
      }
      case 'IFCCOMPOSITEPROFILEDEF': return refs(p.args[2]).flatMap((x) => profiles(x, depth + 1));
      case 'IFCDERIVEDPROFILEDEF': {
        const m = operator(ref(p.args[3]));
        return profiles(ref(p.args[2]), depth + 1).map((q) => ({ outer: flat(m, q.outer), holes: q.holes.map((h) => flat(m, h)) }));
      }
      default:
        skip(p.type);
        return [];
    }
  };

  // ------------------------------------------------------------ meshes
  type Builder = { positions: number[]; indices: number[] };
  const pushTriangles = (b: Builder, m: Matrix, vertices: Vec3[], triangles: number[]) => {
    const base = b.positions.length / 3;
    for (const v of vertices) { const p = transform(m, v); b.positions.push(p[0] * scale, p[1] * scale, p[2] * scale); }
    for (const t of triangles) b.indices.push(base + t);
  };
  /** A planar polygon (with holes) in 3D, triangulated in its own plane. */
  const polygon3 = (b: Builder, m: Matrix, outer: Vec3[], holes: Vec3[][]) => {
    if (outer.length < 3) return;
    let normal: Vec3 = [0, 0, 0];
    for (let i = 0; i < outer.length; i++) {
      const [a, c] = [outer[i]!, outer[(i + 1) % outer.length]!];
      normal = [normal[0] + (a[1] - c[1]) * (a[2] + c[2]), normal[1] + (a[2] - c[2]) * (a[0] + c[0]), normal[2] + (a[0] - c[0]) * (a[1] + c[1])];
    }
    const ax = [Math.abs(normal[0]), Math.abs(normal[1]), Math.abs(normal[2])];
    const drop = ax[0]! >= ax[1]! && ax[0]! >= ax[2]! ? 0 : ax[1]! >= ax[2]! ? 1 : 2;
    const [u, v] = drop === 0 ? [1, 2] : drop === 1 ? [2, 0] : [0, 1];
    const all = [outer, ...holes];
    const flatCoords: number[] = [];
    const holeIndex: number[] = [];
    for (const [k, ring] of all.entries()) {
      if (k > 0) holeIndex.push(flatCoords.length / 2);
      for (const p of ring) flatCoords.push(p[u]!, p[v]!);
    }
    pushTriangles(b, m, all.flat(), earcut(flatCoords, holeIndex.length > 0 ? holeIndex : null, 2));
  };
  const extrusion = (b: Builder, m: Matrix, profile: Profile, dir: Vec3, depth: number) => {
    const shift: Vec3 = [dir[0] * depth, dir[1] * depth, dir[2] * depth];
    const rings = [profile.outer, ...profile.holes].filter((r) => r.length >= 3);
    if (rings.length === 0 || profile.outer.length < 3) return;
    const flatCoords: number[] = [];
    const holeIndex: number[] = [];
    rings.forEach((ring, k) => { if (k > 0) holeIndex.push(flatCoords.length / 2); for (const p of ring) flatCoords.push(p[0], p[1]); });
    const tri = earcut(flatCoords, holeIndex.length > 0 ? holeIndex : null, 2);
    const bottom: Vec3[] = rings.flat().map(([x, y]) => [x, y, 0]);
    const top: Vec3[] = bottom.map((p) => [p[0] + shift[0], p[1] + shift[1], p[2] + shift[2]]);
    pushTriangles(b, m, bottom, tri.slice().reverse());
    pushTriangles(b, m, top, tri);
    for (const ring of rings) {
      const n = ring.length;
      const verts: Vec3[] = [];
      for (const [x, y] of ring) verts.push([x, y, 0], [x + shift[0], y + shift[1], shift[2]]);
      const t: number[] = [];
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        t.push(2 * i, 2 * j, 2 * j + 1, 2 * i, 2 * j + 1, 2 * i + 1);
      }
      pushTriangles(b, m, verts, t);
    }
  };
  const faces = (b: Builder, m: Matrix, faceIds: number[]) => {
    for (const f of faceIds) {
      const face = get(f);
      if (face === undefined) continue;
      let outer: Vec3[] | undefined;
      const holes: Vec3[][] = [];
      for (const boundId of refs(face.args[0])) {
        const bound = get(boundId);
        const loop = get(ref(bound?.args[0]));
        if (bound === undefined || loop === undefined || loop.type !== 'IFCPOLYLOOP') { if (loop !== undefined) skip(loop.type); continue; }
        let pts = refs(loop.args[0]).map(point);
        if (enumOf(bound.args[1]) === 'F') pts = pts.reverse();
        if (bound.type === 'IFCFACEOUTERBOUND' && outer === undefined) outer = pts; else holes.push(pts);
      }
      if (outer === undefined && holes.length > 0) outer = holes.shift();
      if (outer !== undefined) polygon3(b, m, outer, holes);
    }
  };
  const pointList = (id: number | undefined): Vec3[] => {
    const list = get(id);
    return (Array.isArray(list?.args[0]) ? list!.args[0] : []).map((p) => { const c = nums(p as StepValue); return [c[0] ?? 0, c[1] ?? 0, c[2] ?? 0] as Vec3; });
  };
  const sweepDisk = (b: Builder, m: Matrix, directrix: Vec3[], radius: number) => {
    const steps = 12;
    for (let i = 0; i + 1 < directrix.length; i++) {
      const [a, c] = [directrix[i]!, directrix[i + 1]!];
      const axis = normalise(sub(c, a));
      const helper: Vec3 = Math.abs(axis[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
      const u = normalise(cross(axis, helper));
      const v = cross(axis, u);
      const verts: Vec3[] = [];
      for (let k = 0; k < steps; k++) {
        const t = (2 * Math.PI * k) / steps;
        const o: Vec3 = [u[0] * Math.cos(t) * radius + v[0] * Math.sin(t) * radius, u[1] * Math.cos(t) * radius + v[1] * Math.sin(t) * radius, u[2] * Math.cos(t) * radius + v[2] * Math.sin(t) * radius];
        verts.push([a[0] + o[0], a[1] + o[1], a[2] + o[2]], [c[0] + o[0], c[1] + o[1], c[2] + o[2]]);
      }
      const t: number[] = [];
      for (let k = 0; k < steps; k++) { const j = (k + 1) % steps; t.push(2 * k, 2 * j, 2 * j + 1, 2 * k, 2 * j + 1, 2 * k + 1); }
      pushTriangles(b, m, verts, t);
    }
  };
  const item = (b: Builder, m: Matrix, id: number, depth: number): void => {
    const i = get(id);
    if (i === undefined || depth > 16) return;
    switch (i.type) {
      case 'IFCEXTRUDEDAREASOLID': {
        const at = multiply(m, placementOf(ref(i.args[1])));
        const dir = direction(ref(i.args[2]), [0, 0, 1]);
        const depthOf = num(i.args[3]) ?? 0;
        for (const p of profiles(ref(i.args[0]))) extrusion(b, at, p, dir, depthOf);
        return;
      }
      case 'IFCFACETEDBREP': case 'IFCFACETEDBREPWITHVOIDS': { const shell = get(ref(i.args[0])); if (shell !== undefined) faces(b, m, refs(shell.args[0])); return; }
      case 'IFCSHELLBASEDSURFACEMODEL': case 'IFCFACEBASEDSURFACEMODEL':
        for (const s of refs(i.args[0])) { const shell = get(s); if (shell !== undefined) faces(b, m, refs(shell.args[0])); }
        return;
      case 'IFCCLOSEDSHELL': case 'IFCOPENSHELL': case 'IFCCONNECTEDFACESET': faces(b, m, refs(i.args[0])); return;
      case 'IFCTRIANGULATEDFACESET': case 'IFCTRIANGULATEDIRREGULARNETWORK': {
        const coords = pointList(ref(i.args[0]));
        const pn = Array.isArray(i.args[4]) ? nums(i.args[4]) : [];
        const index = (k: number) => (pn.length > 0 ? (pn[k - 1] ?? 1) : k) - 1;
        const triangles = (Array.isArray(i.args[3]) ? i.args[3] : []).flatMap((t) => nums(t as StepValue).map(index));
        pushTriangles(b, m, coords, triangles);
        return;
      }
      case 'IFCPOLYGONALFACESET': {
        const coords = pointList(ref(i.args[0]));
        const pn = Array.isArray(i.args[3]) ? nums(i.args[3]) : [];
        const at = (k: number): Vec3 => coords[(pn.length > 0 ? (pn[k - 1] ?? 1) : k) - 1] ?? [0, 0, 0];
        for (const f of refs(i.args[2])) {
          const face = get(f);
          if (face === undefined) continue;
          const outer = nums(face.args[0]).map(at);
          const holes = face.type === 'IFCINDEXEDPOLYGONALFACEWITHVOIDS' ? (Array.isArray(face.args[1]) ? face.args[1] : []).map((h) => nums(h as StepValue).map(at)) : [];
          polygon3(b, m, outer, holes);
        }
        return;
      }
      case 'IFCMAPPEDITEM': {
        const source = get(ref(i.args[0]));
        if (source === undefined) return;
        const placed = multiply(m, multiply(operator(ref(i.args[1])), placementOf(ref(source.args[0]))));
        const rep = get(ref(source.args[1]));
        for (const x of refs(rep?.args[3])) item(b, placed, x, depth + 1);
        return;
      }
      case 'IFCBOOLEANRESULT': case 'IFCBOOLEANCLIPPINGRESULT': {
        booleansUncut += 1;
        const first = ref(i.args[1]);
        if (first !== undefined) item(b, m, first, depth + 1);
        return;
      }
      case 'IFCCSGSOLID': { const root = ref(i.args[0]); if (root !== undefined) item(b, m, root, depth + 1); return; }
      case 'IFCBLOCK': {
        const at = multiply(m, placementOf(ref(i.args[0])));
        const [x, y, z] = [num(i.args[1]) ?? 0, num(i.args[2]) ?? 0, num(i.args[3]) ?? 0];
        extrusion(b, at, { outer: [[0, 0], [x, 0], [x, y], [0, y]], holes: [] }, [0, 0, 1], z);
        return;
      }
      case 'IFCRIGHTCIRCULARCYLINDER': {
        const at = multiply(m, placementOf(ref(i.args[0])));
        const [h, r] = [num(i.args[1]) ?? 0, num(i.args[2]) ?? 0];
        extrusion(b, at, { outer: circlePoints(0, 0, r, r), holes: [] }, [0, 0, 1], h);
        return;
      }
      case 'IFCSWEPTDISKSOLID': case 'IFCSWEPTDISKSOLIDPOLYGONAL': {
        const d = get(ref(i.args[0]));
        const r = num(i.args[1]) ?? 0;
        let path: Vec3[] | undefined;
        if (d?.type === 'IFCPOLYLINE') path = refs(d.args[0]).map(point);
        else if (d?.type === 'IFCINDEXEDPOLYCURVE' && !Array.isArray(d.args[1])) path = pointList(ref(d.args[0]));
        if (path === undefined) { skip(d?.type ?? i.type); return; }
        sweepDisk(b, m, path, r);
        return;
      }
      default:
        skip(i.type);
    }
  };

  const bodyOf = (representationId: number | undefined): number[] => {
    const shape = get(representationId);
    if (shape === undefined) return [];
    const reps = refs(shape.args[2]).map((r) => step.get(r)!).filter((r) => r !== undefined);
    const chosen = reps.find((r) => str(r.args[1]) === 'Body') ?? reps.find((r) => str(r.args[1]) === 'Facetation')
      ?? reps.find((r) => ['SweptSolid', 'Brep', 'Tessellation', 'MappedRepresentation', 'CSG', 'Clipping', 'SurfaceModel', 'AdvancedSweptSolid', 'SolidModel'].includes(str(r.args[2]) ?? ''));
    return chosen === undefined ? [] : refs(chosen.args[3]);
  };

  const meshes: IfcMesh[] = [];
  let elementsWithout = 0;
  for (const element of model.elements) {
    const upper = element.type.toUpperCase();
    if (UNDRAWN.has(upper) || element.spatial) continue;
    const instance = step.get(element.id)!;
    const items = bodyOf(ref(instance.args[6]));
    if (items.length === 0) { elementsWithout += 1; continue; }
    const at = objectPlacement(ref(instance.args[5]));
    const byColour = new Map<string, { colour: [number, number, number, number]; builder: Builder }>();
    for (const x of items) {
      const colour = styledColour(step, styled, x) ?? colourOfClass(upper);
      const key = colour.join(',');
      const slot = byColour.get(key) ?? { colour, builder: { positions: [], indices: [] } };
      byColour.set(key, slot);
      item(slot.builder, at, x, 0);
    }
    const primitives = [...byColour.values()].filter((s) => s.builder.indices.length > 0).map((s) => ({ positions: s.builder.positions, indices: s.builder.indices, colour: s.colour }));
    if (primitives.length === 0) { elementsWithout += 1; continue; }
    meshes.push({ element, primitives });
  }
  const drawn = new Set(meshes.map((m) => m.element.id));
  const openingsUncut = step.ofType('IFCRELVOIDSELEMENT').filter((id) => drawn.has(ref(step.get(id)!.args[4]) ?? -1)).length;
  return { meshes, notDrawn, booleansUncut, openingsUncut, elementsWithout };
}

/** An item's colour: its own style, or that of the representation a mapped item draws. */
function styledColour(step: StepFile, styled: Map<number, [number, number, number, number]>, itemId: number, depth = 0): [number, number, number, number] | undefined {
  const own = styled.get(itemId);
  if (own !== undefined || depth > 4) return own;
  const i = step.get(itemId);
  if (i?.type === 'IFCMAPPEDITEM') {
    const source = step.get(ref(i.args[0]) ?? -1);
    const rep = source === undefined ? undefined : step.get(ref(source.args[1]) ?? -1);
    for (const x of refs(rep?.args[3])) { const c = styledColour(step, styled, x, depth + 1); if (c !== undefined) return c; }
  }
  if (i?.type === 'IFCBOOLEANRESULT' || i?.type === 'IFCBOOLEANCLIPPINGRESULT') {
    const first = ref(i.args[1]);
    if (first !== undefined) return styledColour(step, styled, first, depth + 1);
  }
  return undefined;
}

