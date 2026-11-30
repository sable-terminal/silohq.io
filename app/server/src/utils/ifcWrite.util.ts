// IFC written (D356). Pure: no I/O.
//
// - A model Silo read from an IFC file is written back as that file, unchanged, with Silo's own
//   property sets added (augmentIfc): one on the project holding what must travel with the export
//   (its markings first), and one on each element Silo has something to say about (the objects
//   standing on it and their state), in the file's own schema (IFC2X3 gets the owner history its
//   relations need). The header says it was exported by Silo, with its markings.
// - Any other model is written as IFC4 (writeIfc): a project in metres, a site, a building and a
//   storey, and an element a part of the model, each a building element proxy whose body is a
//   triangulated face set, with the same property sets.
//
// GlobalIds are the standard's 22-character compression of a 128-bit identifier.

import { randomBytes } from 'node:crypto';
import { stepReal, stepString, type StepFile } from './step.util.ts';

const GUID_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_$';

/** A 128-bit identifier (32 hex digits, or random) as an IFC GlobalId. */
export function ifcGuid(hex = randomBytes(16).toString('hex')): string {
  const bytes = Buffer.from(hex.replace(/-/g, ''), 'hex');
  if (bytes.length !== 16) throw new Error('a GlobalId compresses 16 bytes');
  const b64 = (v: number, length: number) => {
    let out = '';
    for (let i = 0; i < length; i++) { out = GUID_CHARS[v % 64]! + out; v = Math.floor(v / 64); }
    return out;
  };
  let out = b64(bytes[0]!, 2);
  for (let i = 1; i < 16; i += 3) out += b64((bytes[i]! << 16) + (bytes[i + 1]! << 8) + bytes[i + 2]!, 4);
  return out;
}

/** An IFC GlobalId back to its 32 hex digits. */
export function ifcGuidHex(guid: string): string {
  if (!/^[0-9A-Za-z_$]{22}$/.test(guid)) throw new Error('not an IFC GlobalId');
  const value = (s: string) => [...s].reduce((v, c) => v * 64 + GUID_CHARS.indexOf(c), 0);
  const bytes = [value(guid.slice(0, 2))];
  for (let i = 2; i < 22; i += 4) {
    const v = value(guid.slice(i, i + 4));
    bytes.push((v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff);
  }
  return Buffer.from(bytes).toString('hex');
}

class Writer {
  private readonly lines: string[] = [];
  next: number;
  constructor(first: number) { this.next = first; }
  add(type: string, args: string[]): number {
    const id = this.next++;
    this.lines.push(`#${id}=${type}(${args.join(',')});`);
    return id;
  }
  text(): string { return this.lines.join('\n'); }
}

const refList = (ids: readonly number[]) => `(${ids.map((i) => `#${i}`).join(',')})`;

function header(name: string, description: readonly string[], schema: string, at: Date): string {
  return [
    'ISO-10303-21;', 'HEADER;',
    `FILE_DESCRIPTION((${['ViewDefinition [ReferenceView]', ...description].map(stepString).join(',')}),'2;1');`,
    `FILE_NAME(${stepString(name)},${stepString(at.toISOString().slice(0, 19))},(''),(''),'Silo','Silo','');`,
    `FILE_SCHEMA(('${schema}'));`, 'ENDSEC;',
  ].join('\n');
}

/** Property sets as Silo writes them: text values, on one or more objects. */
function propertySet(w: Writer, owner: string, name: string, values: Record<string, string>, on: readonly number[]): void {
  const props = Object.entries(values).map(([k, v]) => w.add('IFCPROPERTYSINGLEVALUE', [stepString(k), '$', `IFCTEXT(${stepString(v)})`, '$']));
  if (props.length === 0 || on.length === 0) return;
  const set = w.add('IFCPROPERTYSET', [stepString(ifcGuid()), owner, stepString(name), '$', refList(props)]);
  w.add('IFCRELDEFINESBYPROPERTIES', [stepString(ifcGuid()), owner, '$', '$', refList(on), `#${set}`]);
}

export interface IfcAdditions {
  /** Lines that must travel with the file (its markings first), on the project and in the header. */
  stamp: readonly string[];
  /** Silo's properties by element GlobalId. */
  elements: ReadonlyMap<string, Record<string, string>>;
  /** The property set's name. */
  setName: string;
}

/** The IFC file Silo read, as it was, with Silo's property sets added. */
export function augmentIfc(source: string, step: StepFile, additions: IfcAdditions, name: string, at: Date): string {
  const dataAt = source.search(/\bDATA\b[^;]*;/);
  const end = source.lastIndexOf('ENDSEC;');
  if (dataAt < 0 || end < dataAt) throw new Error('the file has no data section to add to');
  const schema = step.header.schemas[0] ?? 'IFC4';
  // IFC2X3 needs an owner history on every rooted instance: the file's own.
  const owner = schema === 'IFC2X3' ? (step.ofType('IFCOWNERHISTORY')[0] === undefined ? '$' : `#${step.ofType('IFCOWNERHISTORY')[0]}`) : '$';
  const byGuid = new Map<string, number>();
  const rooted = /^[A-Z0-9_]+\s*\(\s*'([0-9A-Za-z_$]{22})'/;
  for (const id of step.ids) {
    const m = rooted.exec(step.text(id)!.slice(0, 64));
    if (m !== null && !byGuid.has(m[1]!)) byGuid.set(m[1]!, id);
  }
  const w = new Writer(step.maxId + 1);
  const project = step.ofType('IFCPROJECT')[0];
  if (project !== undefined) propertySet(w, owner, `${additions.setName} export`, Object.fromEntries(additions.stamp.map((line, i) => [`Line ${i + 1}`, line])), [project]);
  for (const [guid, values] of additions.elements) {
    const id = byGuid.get(guid);
    if (id !== undefined) propertySet(w, owner, additions.setName, values, [id]);
  }
  const data = source.slice(source.indexOf(';', dataAt) + 1, end).replace(/\s+$/, '');
  return `${header(name, additions.stamp.map((s) => `Silo: ${s}`), schema, at)}\nDATA;\n${data.replace(/^\s+/, '')}\n${w.text()}\nENDSEC;\nEND-ISO-10303-21;\n`;
}

export interface IfcPart {
  name: string;
  /** Kept where the part has one (a model's node named by a GlobalId keeps it). */
  globalId?: string | undefined;
  /** In metres, Z up. */
  positions: readonly number[];
  indices: readonly number[];
}

/** A model as IFC4: a building element proxy a part, each its triangles. */
export function writeIfc(input: { name: string; parts: readonly IfcPart[]; additions: IfcAdditions; at: Date }): string {
  const w = new Writer(1);
  const origin = w.add('IFCCARTESIANPOINT', ['(0.,0.,0.)']);
  const axis = w.add('IFCAXIS2PLACEMENT3D', [`#${origin}`, '$', '$']);
  const context = w.add('IFCGEOMETRICREPRESENTATIONCONTEXT', ['$', "'Model'", '3', '1.E-05', `#${axis}`, '$']);
  const body = w.add('IFCGEOMETRICREPRESENTATIONSUBCONTEXT', ["'Body'", "'Model'", '*', '*', '*', '*', `#${context}`, '$', '.MODEL_VIEW.', '$']);
  const metre = w.add('IFCSIUNIT', ['*', '.LENGTHUNIT.', '$', '.METRE.']);
  const units = w.add('IFCUNITASSIGNMENT', [`(#${metre})`]);
  const project = w.add('IFCPROJECT', [stepString(ifcGuid()), '$', stepString(input.name), '$', '$', '$', '$', `(#${context})`, `#${units}`]);
  const placement = w.add('IFCLOCALPLACEMENT', ['$', `#${axis}`]);
  const site = w.add('IFCSITE', [stepString(ifcGuid()), '$', "'Site'", '$', '$', `#${placement}`, '$', '$', '.ELEMENT.', '$', '$', '$', '$', '$']);
  const building = w.add('IFCBUILDING', [stepString(ifcGuid()), '$', stepString(input.name), '$', '$', `#${placement}`, '$', '$', '.ELEMENT.', '$', '$', '$']);
  const storey = w.add('IFCBUILDINGSTOREY', [stepString(ifcGuid()), '$', "'Model'", '$', '$', `#${placement}`, '$', '$', '.ELEMENT.', '$']);
  w.add('IFCRELAGGREGATES', [stepString(ifcGuid()), '$', '$', '$', `#${project}`, `(#${site})`]);
  w.add('IFCRELAGGREGATES', [stepString(ifcGuid()), '$', '$', '$', `#${site}`, `(#${building})`]);
  w.add('IFCRELAGGREGATES', [stepString(ifcGuid()), '$', '$', '$', `#${building}`, `(#${storey})`]);
  const byGuid = new Map<string, number>();
  const elements: number[] = [];
  for (const part of input.parts) {
    if (part.indices.length < 3) continue;
    const points: string[] = [];
    for (let i = 0; i < part.positions.length; i += 3) points.push(`(${stepReal(part.positions[i]!)},${stepReal(part.positions[i + 1]!)},${stepReal(part.positions[i + 2]!)})`);
    const triangles: string[] = [];
    for (let i = 0; i + 2 < part.indices.length; i += 3) triangles.push(`(${part.indices[i]! + 1},${part.indices[i + 1]! + 1},${part.indices[i + 2]! + 1})`);
    const list = w.add('IFCCARTESIANPOINTLIST3D', [`(${points.join(',')})`]);
    const faces = w.add('IFCTRIANGULATEDFACESET', [`#${list}`, '$', '$', `(${triangles.join(',')})`, '$']);
    const shape = w.add('IFCSHAPEREPRESENTATION', [`#${body}`, "'Body'", "'Tessellation'", `(#${faces})`]);
    const definition = w.add('IFCPRODUCTDEFINITIONSHAPE', ['$', '$', `(#${shape})`]);
    const guid = part.globalId !== undefined && /^[0-9A-Za-z_$]{22}$/.test(part.globalId) ? part.globalId : ifcGuid();
    const element = w.add('IFCBUILDINGELEMENTPROXY', [stepString(guid), '$', stepString(part.name), '$', '$', `#${placement}`, `#${definition}`, '$', '.NOTDEFINED.']);
    elements.push(element);
    byGuid.set(guid, element);
    if (part.globalId !== undefined) byGuid.set(part.globalId, element);
    byGuid.set(part.name, element);
  }
  if (elements.length > 0) w.add('IFCRELCONTAINEDINSPATIALSTRUCTURE', [stepString(ifcGuid()), '$', '$', '$', refList(elements), `#${storey}`]);
  propertySet(w, '$', `${input.additions.setName} export`, Object.fromEntries(input.additions.stamp.map((line, i) => [`Line ${i + 1}`, line])), [project]);
  for (const [key, values] of input.additions.elements) {
    const id = byGuid.get(key);
    if (id !== undefined) propertySet(w, '$', input.additions.setName, values, [id]);
  }
  return `${header(input.name, input.additions.stamp.map((s) => `Silo: ${s}`), 'IFC4', input.at)}\nDATA;\n${w.text()}\nENDSEC;\nEND-ISO-10303-21;\n`;
}
