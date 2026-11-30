// DICOM medical images (D359): a Part 10 file read (its preamble, its file meta information and its
// data set, in implicit or explicit VR, little or big endian, or deflated), its attributes listed by
// name with the identifying ones marked, its frames drawn for viewing, and a de-identified copy
// written. Pure but for JPEG 2000, decoded by OpenJPEG (the WebAssembly build Silo reads rasters with).
//
// Silo shows and indexes images; it is never a diagnostic tool, and says so wherever it shows one.
//
// - Frames: native pixel data (8, 16 or 32 bits, signed or not, monochrome, RGB, YBR_FULL or palette
//   colour, by pixel or by plane), RLE Lossless, and JPEG 2000 are decoded and drawn with the file's
//   rescale and window (or the frame's own range); a JPEG baseline frame is handed on as the JPEG it
//   is, for the browser to draw. Other compressions (JPEG lossless, JPEG-LS) are not decoded, and
//   that is said.
// - De-identification: the Basic Application Level Confidentiality Profile (PS3.15 Annex E): each
//   attribute in Silo's table of the profile given its action (removed, emptied, given a dummy
//   value, kept), every UID that names an instance replaced (consistently within the copy), every
//   private attribute, curve and overlay data and comment removed, at any depth of sequence; Patient
//   Identity Removed set to YES and the method recorded (code 113100). Pixel data is copied as it is,
//   never re-encoded: text burned into the pixels is not cleaned, and the copy says when the file
//   does not declare it free of any.

import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { inflateRawSync } from 'node:zlib';
import { encodePng } from './rasterTiles.util.ts';

export class DicomError extends Error {}

export interface DicomElement {
  tag: number;
  vr: string;
  /** Raw value bytes, the items of a sequence, or the fragments of encapsulated pixel data. */
  value: Buffer | DicomElement[][] | Buffer[];
  undefinedLength?: boolean;
}

export interface DicomFile {
  meta: DicomElement[];
  dataset: DicomElement[];
  transferSyntax: string;
  littleEndian: boolean;
  explicit: boolean;
}

export const TS = {
  implicitLE: '1.2.840.10008.1.2', explicitLE: '1.2.840.10008.1.2.1', deflatedLE: '1.2.840.10008.1.2.1.99', explicitBE: '1.2.840.10008.1.2.2',
  jpegBaseline: '1.2.840.10008.1.2.4.50', jpegExtended: '1.2.840.10008.1.2.4.51', jpegLossless: '1.2.840.10008.1.2.4.57', jpegLosslessSV1: '1.2.840.10008.1.2.4.70',
  jpegLS: '1.2.840.10008.1.2.4.80', jpegLSNear: '1.2.840.10008.1.2.4.81', j2kLossless: '1.2.840.10008.1.2.4.90', j2k: '1.2.840.10008.1.2.4.91', rle: '1.2.840.10008.1.2.5',
} as const;
const NATIVE = new Set<string>([TS.implicitLE, TS.explicitLE, TS.deflatedLE, TS.explicitBE]);

// ----------------------------------------------------------------------------- the dictionary

/** Tag (eight hex digits), VR and keyword: the attributes Silo names. Anything else is shown by its tag. */
const DICTIONARY_TEXT = `
00020000 UL FileMetaInformationGroupLength|00020001 OB FileMetaInformationVersion|00020002 UI MediaStorageSOPClassUID|00020003 UI MediaStorageSOPInstanceUID
00020010 UI TransferSyntaxUID|00020012 UI ImplementationClassUID|00020013 SH ImplementationVersionName|00020016 AE SourceApplicationEntityTitle
00080005 CS SpecificCharacterSet|00080008 CS ImageType|00080012 DA InstanceCreationDate|00080013 TM InstanceCreationTime|00080014 UI InstanceCreatorUID
00080016 UI SOPClassUID|00080018 UI SOPInstanceUID|00080020 DA StudyDate|00080021 DA SeriesDate|00080022 DA AcquisitionDate|00080023 DA ContentDate
00080024 DA OverlayDate|00080025 DA CurveDate|0008002A DT AcquisitionDateTime|00080030 TM StudyTime|00080031 TM SeriesTime|00080032 TM AcquisitionTime
00080033 TM ContentTime|00080034 TM OverlayTime|00080035 TM CurveTime|00080050 SH AccessionNumber|00080060 CS Modality|00080064 CS ConversionType
00080070 LO Manufacturer|00080080 LO InstitutionName|00080081 ST InstitutionAddress|00080090 PN ReferringPhysicianName|00080092 ST ReferringPhysicianAddress
00080094 SH ReferringPhysicianTelephoneNumbers|00080096 SQ ReferringPhysicianIdentificationSequence|00080100 SH CodeValue|00080102 SH CodingSchemeDesignator
00080104 LO CodeMeaning|00081010 SH StationName|00081030 LO StudyDescription|0008103E LO SeriesDescription|00081040 LO InstitutionalDepartmentName
00081048 PN PhysiciansOfRecord|00081049 SQ PhysiciansOfRecordIdentificationSequence|00081050 PN PerformingPhysicianName
00081052 SQ PerformingPhysicianIdentificationSequence|00081060 PN NameOfPhysiciansReadingStudy|00081062 SQ PhysiciansReadingStudyIdentificationSequence
00081070 PN OperatorsName|00081072 SQ OperatorIdentificationSequence|00081080 LO AdmittingDiagnosesDescription|00081084 SQ AdmittingDiagnosesCodeSequence
00081090 LO ManufacturerModelName|00081110 SQ ReferencedStudySequence|00081111 SQ ReferencedPerformedProcedureStepSequence|00081120 SQ ReferencedPatientSequence
00081140 SQ ReferencedImageSequence|00081150 UI ReferencedSOPClassUID|00081155 UI ReferencedSOPInstanceUID|00082111 ST DerivationDescription
00100010 PN PatientName|00100020 LO PatientID|00100021 LO IssuerOfPatientID|00100030 DA PatientBirthDate|00100032 TM PatientBirthTime|00100040 CS PatientSex
00100050 SQ PatientInsurancePlanCodeSequence|00101000 LO OtherPatientIDs|00101001 PN OtherPatientNames|00101002 SQ OtherPatientIDsSequence
00101005 PN PatientBirthName|00101010 AS PatientAge|00101020 DS PatientSize|00101030 DS PatientWeight|00101040 LO PatientAddress|00101060 PN PatientMotherBirthName
00101080 LO MilitaryRank|00101081 LO BranchOfService|00101090 LO MedicalRecordLocator|00102000 LO MedicalAlerts|00102110 LO Allergies
00102150 LO CountryOfResidence|00102152 LO RegionOfResidence|00102154 SH PatientTelephoneNumbers|00102160 SH EthnicGroup|00102180 SH Occupation
001021A0 CS SmokingStatus|001021B0 LT AdditionalPatientHistory|001021C0 US PregnancyStatus|001021D0 DA LastMenstrualDate|001021F0 LO PatientReligiousPreference
00104000 LT PatientComments|00120062 CS PatientIdentityRemoved|00120063 LO DeidentificationMethod|00120064 SQ DeidentificationMethodCodeSequence
00180015 CS BodyPartExamined|00180050 DS SliceThickness|00180060 DS KVP|00180088 DS SpacingBetweenSlices|00181000 LO DeviceSerialNumber|00181002 UI DeviceUID
00181020 LO SoftwareVersions|00181030 LO ProtocolName|00181150 IS ExposureTime|00181151 IS XRayTubeCurrent|00185100 CS PatientPosition|00184000 LT AcquisitionComments
0018700A SH DetectorID|00189424 LT AcquisitionProtocolDescription|0020000D UI StudyInstanceUID|0020000E UI SeriesInstanceUID|00200010 SH StudyID|00200011 IS SeriesNumber
00200012 IS AcquisitionNumber|00200013 IS InstanceNumber|00200020 CS PatientOrientation|00200032 DS ImagePositionPatient|00200037 DS ImageOrientationPatient
00200052 UI FrameOfReferenceUID|00200060 CS Laterality|00200200 UI SynchronizationFrameOfReferenceUID|00201041 DS SliceLocation|00204000 LT ImageComments
00280002 US SamplesPerPixel|00280004 CS PhotometricInterpretation|00280006 US PlanarConfiguration|00280008 IS NumberOfFrames|00280010 US Rows|00280011 US Columns
00280030 DS PixelSpacing|00280100 US BitsAllocated|00280101 US BitsStored|00280102 US HighBit|00280103 US PixelRepresentation|00280301 CS BurnedInAnnotation
00281050 DS WindowCenter|00281051 DS WindowWidth|00281052 DS RescaleIntercept|00281053 DS RescaleSlope|00281054 LO RescaleType|00281101 US RedPaletteColorLookupTableDescriptor
00281102 US GreenPaletteColorLookupTableDescriptor|00281103 US BluePaletteColorLookupTableDescriptor|00281201 OW RedPaletteColorLookupTableData
00281202 OW GreenPaletteColorLookupTableData|00281203 OW BluePaletteColorLookupTableData|00282110 CS LossyImageCompression|00284000 LT ImagePresentationComments
00321032 PN RequestingPhysician|00321033 LO RequestingService|00321060 LO RequestedProcedureDescription|00324000 LT StudyComments|00380010 LO AdmissionID
00380300 LO CurrentPatientLocation|00380400 LO PatientInstitutionResidence|00380500 LO PatientState|00400006 PN ScheduledPerformingPhysicianName
00400241 AE PerformedStationAETitle|00400242 SH PerformedStationName|00400243 SH PerformedLocation|00400244 DA PerformedProcedureStepStartDate
00400245 TM PerformedProcedureStepStartTime|00400253 SH PerformedProcedureStepID|00400254 LO PerformedProcedureStepDescription|00400275 SQ RequestAttributesSequence
00400555 SQ AcquisitionContextSequence|00401001 SH RequestedProcedureID|00402016 LO PlacerOrderNumberImagingServiceRequest|00402017 LO FillerOrderNumberImagingServiceRequest
0040A124 UI UID|0040A730 SQ ContentSequence|00700084 PN ContentCreatorName|00880140 UI StorageMediaFileSetUID|20300020 LO TextString|30060024 UI ReferencedFrameOfReferenceUID
04000561 SQ OriginalAttributesSequence|40080114 PN PhysicianApprovingInterpretation|7FE00010 OW PixelData`;

const DICTIONARY = new Map<number, { vr: string; keyword: string }>(DICTIONARY_TEXT.split(/[|\n]/).map((e) => e.trim()).filter(Boolean).map((e) => {
  const [tag, vr, keyword] = e.split(' ');
  return [parseInt(tag!, 16), { vr: vr!, keyword: keyword! }];
}));
const KEYWORD = new Map([...DICTIONARY].map(([tag, d]) => [d.keyword, tag]));
export const tagOf = (keyword: string): number => KEYWORD.get(keyword) ?? (() => { throw new Error(`no DICOM keyword ${keyword}`); })();
export const tagText = (tag: number) => `(${(tag >>> 16).toString(16).toUpperCase().padStart(4, '0')},${(tag & 0xffff).toString(16).toUpperCase().padStart(4, '0')})`;
export const keywordOf = (tag: number): string => DICTIONARY.get(tag)?.keyword ?? ((tag >>> 16) % 2 === 1 ? 'Private' : 'Unknown');

// ----------------------------------------------------------------------------- the Basic Profile

/** PS3.15 Annex E Basic Profile actions for the attributes Silo lists: D dummy, Z empty, X remove, K keep, U new UID. */
const PROFILE: ReadonlyMap<number, 'D' | 'Z' | 'X' | 'U'> = new Map(([
  ['AccessionNumber', 'Z'], ['InstitutionName', 'X'], ['InstitutionAddress', 'X'], ['ReferringPhysicianName', 'Z'], ['ReferringPhysicianAddress', 'X'],
  ['ReferringPhysicianTelephoneNumbers', 'X'], ['ReferringPhysicianIdentificationSequence', 'X'], ['StationName', 'X'], ['StudyDescription', 'X'], ['SeriesDescription', 'X'],
  ['InstitutionalDepartmentName', 'X'], ['PhysiciansOfRecord', 'X'], ['PhysiciansOfRecordIdentificationSequence', 'X'], ['PerformingPhysicianName', 'X'],
  ['PerformingPhysicianIdentificationSequence', 'X'], ['NameOfPhysiciansReadingStudy', 'X'], ['PhysiciansReadingStudyIdentificationSequence', 'X'], ['OperatorsName', 'X'],
  ['OperatorIdentificationSequence', 'X'], ['AdmittingDiagnosesDescription', 'X'], ['AdmittingDiagnosesCodeSequence', 'X'], ['ReferencedStudySequence', 'X'],
  ['ReferencedPerformedProcedureStepSequence', 'X'], ['ReferencedPatientSequence', 'X'], ['DerivationDescription', 'X'],
  ['InstanceCreatorUID', 'U'], ['SOPInstanceUID', 'U'], ['StudyInstanceUID', 'U'], ['SeriesInstanceUID', 'U'], ['FrameOfReferenceUID', 'U'],
  ['SynchronizationFrameOfReferenceUID', 'U'], ['ReferencedSOPInstanceUID', 'U'], ['UID', 'U'], ['StorageMediaFileSetUID', 'U'], ['ReferencedFrameOfReferenceUID', 'U'],
  ['DeviceUID', 'U'], ['MediaStorageSOPInstanceUID', 'U'],
  ['StudyDate', 'Z'], ['SeriesDate', 'X'], ['AcquisitionDate', 'X'], ['ContentDate', 'Z'], ['OverlayDate', 'X'], ['CurveDate', 'X'], ['AcquisitionDateTime', 'X'],
  ['StudyTime', 'Z'], ['SeriesTime', 'X'], ['AcquisitionTime', 'X'], ['ContentTime', 'Z'], ['OverlayTime', 'X'], ['CurveTime', 'X'], ['InstanceCreationDate', 'X'], ['InstanceCreationTime', 'X'],
  ['PatientName', 'Z'], ['PatientID', 'Z'], ['IssuerOfPatientID', 'X'], ['PatientBirthDate', 'Z'], ['PatientBirthTime', 'X'], ['PatientSex', 'Z'],
  ['PatientInsurancePlanCodeSequence', 'X'], ['OtherPatientIDs', 'X'], ['OtherPatientNames', 'X'], ['OtherPatientIDsSequence', 'X'], ['PatientBirthName', 'X'],
  ['PatientAge', 'X'], ['PatientSize', 'X'], ['PatientWeight', 'X'], ['PatientAddress', 'X'], ['PatientMotherBirthName', 'X'], ['MilitaryRank', 'X'], ['BranchOfService', 'X'],
  ['MedicalRecordLocator', 'X'], ['MedicalAlerts', 'X'], ['Allergies', 'X'], ['CountryOfResidence', 'X'], ['RegionOfResidence', 'X'], ['PatientTelephoneNumbers', 'X'],
  ['EthnicGroup', 'X'], ['Occupation', 'X'], ['SmokingStatus', 'X'], ['AdditionalPatientHistory', 'X'], ['PregnancyStatus', 'X'], ['LastMenstrualDate', 'X'],
  ['PatientReligiousPreference', 'X'], ['PatientComments', 'X'], ['DeviceSerialNumber', 'X'], ['ProtocolName', 'X'], ['AcquisitionComments', 'X'], ['DetectorID', 'X'],
  ['AcquisitionProtocolDescription', 'X'], ['StudyID', 'Z'], ['ImageComments', 'X'], ['RequestingPhysician', 'X'], ['RequestingService', 'X'],
  ['RequestedProcedureDescription', 'X'], ['StudyComments', 'X'], ['AdmissionID', 'X'], ['CurrentPatientLocation', 'X'], ['PatientInstitutionResidence', 'X'],
  ['PatientState', 'X'], ['ScheduledPerformingPhysicianName', 'X'], ['PerformedStationAETitle', 'X'], ['PerformedStationName', 'X'], ['PerformedLocation', 'X'],
  ['PerformedProcedureStepStartDate', 'X'], ['PerformedProcedureStepStartTime', 'X'], ['PerformedProcedureStepID', 'X'], ['PerformedProcedureStepDescription', 'X'],
  ['RequestAttributesSequence', 'X'], ['AcquisitionContextSequence', 'X'], ['RequestedProcedureID', 'X'], ['PlacerOrderNumberImagingServiceRequest', 'Z'],
  ['FillerOrderNumberImagingServiceRequest', 'Z'], ['ContentSequence', 'X'], ['ContentCreatorName', 'Z'], ['TextString', 'X'], ['OriginalAttributesSequence', 'X'],
  ['PhysicianApprovingInterpretation', 'X'], ['ImagePresentationComments', 'X'],
] as const).map(([k, a]) => [tagOf(k), a]));

const isPrivate = (tag: number) => (tag >>> 16) % 2 === 1;
const isCurveOrOverlay = (tag: number) => {
  const group = tag >>> 16;
  const element = tag & 0xffff;
  return (group >= 0x5000 && group <= 0x50ff) || (group >= 0x6000 && group <= 0x60ff && (element === 0x3000 || element === 0x4000));
};
/** Whether an attribute identifies a person or an instance: what the Basic Profile acts on (not keeps). */
export const isIdentifying = (tag: number): boolean => PROFILE.has(tag) || isPrivate(tag) || isCurveOrOverlay(tag);
export const PROFILE_ATTRIBUTES = PROFILE.size;

// ----------------------------------------------------------------------------- reading

const LONG_VR = new Set(['OB', 'OD', 'OF', 'OL', 'OV', 'OW', 'SQ', 'UC', 'UN', 'UR', 'UT']);
const ITEM = 0xfffee000;
const ITEM_END = 0xfffee00d;
const SEQUENCE_END = 0xfffee0dd;

class Reader {
  at = 0;
  readonly b: Buffer;
  readonly little: boolean;
  readonly explicit: boolean;
  /** Stop before the pixel data: a file's header read from its first bytes. */
  headerOnly = false;
  constructor(b: Buffer, little: boolean, explicit: boolean) { this.b = b; this.little = little; this.explicit = explicit; }
  u16(): number { const v = this.little ? this.b.readUInt16LE(this.at) : this.b.readUInt16BE(this.at); this.at += 2; return v; }
  u32(): number { const v = this.little ? this.b.readUInt32LE(this.at) : this.b.readUInt32BE(this.at); this.at += 4; return v; }
  tag(): number { const g = this.u16(); const e = this.u16(); return ((g << 16) | e) >>> 0; }
  need(n: number) { if (this.at + n > this.b.length) throw new DicomError('the file ends inside an attribute'); }

  /** Elements until the end, or until the delimiter that ends an item or sequence of undefined length. */
  elements(end: number, stopAt?: number): DicomElement[] {
    const out: DicomElement[] = [];
    while (this.at < end) {
      this.need(8);
      const start = this.at;
      const tag = this.tag();
      if (this.headerOnly && tag === 0x7fe00010) { this.at = start; return out; }
      if (stopAt !== undefined && tag === stopAt) { this.u32(); return out; }
      if (tag === ITEM_END || tag === SEQUENCE_END) { this.u32(); continue; }
      let vr: string;
      let length: number;
      // Item tags are always implicit.
      if (this.explicit && (tag >>> 16) !== 0xfffe) {
        vr = this.b.toString('latin1', this.at, this.at + 2);
        this.at += 2;
        if (!/^[A-Z]{2}$/.test(vr)) throw new DicomError(`attribute ${tagText(tag)} at byte ${start} has no VR`);
        if (LONG_VR.has(vr)) { this.at += 2; length = this.u32(); } else length = this.u16();
      } else {
        vr = DICTIONARY.get(tag)?.vr ?? ((tag & 0xffff) === 0 ? 'UL' : 'UN');
        length = this.u32();
      }
      const undefinedLength = length === 0xffffffff;
      if (vr === 'SQ' || (undefinedLength && vr === 'UN' && tag !== 0x7fe00010)) {
        out.push({ tag, vr: 'SQ', value: this.items(undefinedLength ? undefined : this.at + length), undefinedLength });
        continue;
      }
      if (undefinedLength) {
        if (tag !== 0x7fe00010) throw new DicomError(`attribute ${tagText(tag)} has an undefined length`);
        out.push({ tag, vr, value: this.fragments(), undefinedLength: true });
        continue;
      }
      this.need(length);
      out.push({ tag, vr, value: this.b.subarray(this.at, this.at + length) });
      this.at += length;
    }
    return out;
  }

  items(end: number | undefined): DicomElement[][] {
    const items: DicomElement[][] = [];
    while (end === undefined || this.at < end) {
      this.need(8);
      const tag = this.tag();
      const length = this.u32();
      if (tag === SEQUENCE_END) break;
      if (tag !== ITEM) throw new DicomError(`a sequence holds ${tagText(tag)} where an item belongs`);
      items.push(length === 0xffffffff ? this.elements(this.b.length, ITEM_END) : this.elements(this.at + length));
    }
    return items;
  }

  fragments(): Buffer[] {
    const out: Buffer[] = [];
    for (;;) {
      this.need(8);
      const tag = this.tag();
      const length = this.u32();
      if (tag === SEQUENCE_END) return out;
      if (tag !== ITEM) throw new DicomError('encapsulated pixel data holds something other than items');
      this.need(length);
      out.push(this.b.subarray(this.at, this.at + length));
      this.at += length;
    }
  }
}

/** Whether the bytes are a DICOM Part 10 file. */
export const isDicom = (bytes: Buffer): boolean => bytes.length > 132 && bytes.toString('latin1', 128, 132) === 'DICM';

/** The file's attributes up to its pixel data, from as many of its first bytes as are given (a large file's head). */
export function readDicomHeader(bytes: Buffer): DicomFile {
  return readDicom(bytes, true);
}

export function readDicom(bytes: Buffer, headerOnly = false): DicomFile {
  if (!isDicom(bytes)) throw new DicomError('not a DICOM file: it has no DICM after its preamble');
  const metaReader = new Reader(bytes, true, true);
  metaReader.at = 132;
  const meta: DicomElement[] = [];
  while (metaReader.at + 8 <= bytes.length && bytes.readUInt16LE(metaReader.at) === 0x0002) meta.push(...metaReader.elements(metaReader.at + 1, undefined).slice(0, 1));
  const ts = text(meta.find((e) => e.tag === 0x00020010)) ?? '';
  if (ts === '') throw new DicomError('the file meta information names no transfer syntax');
  const little = ts !== TS.explicitBE;
  const explicit = ts !== TS.implicitLE;
  let body = bytes.subarray(metaReader.at);
  if (ts === TS.deflatedLE) {
    try { body = inflateRawSync(body); } catch { throw new DicomError('the deflated data set does not inflate'); }
  }
  const reader = new Reader(body, little, explicit);
  reader.headerOnly = headerOnly;
  return { meta, dataset: reader.elements(body.length), transferSyntax: ts, littleEndian: little, explicit };
}

// ----------------------------------------------------------------------------- values

const STRING_VR = new Set(['AE', 'AS', 'CS', 'DA', 'DS', 'DT', 'IS', 'LO', 'LT', 'PN', 'SH', 'ST', 'TM', 'UC', 'UI', 'UR', 'UT']);

/** An element's text, its padding taken off; undefined for no element or a value that is not text. */
export function text(e: DicomElement | undefined, utf8 = false): string | undefined {
  if (e === undefined || !Buffer.isBuffer(e.value) || !STRING_VR.has(e.vr)) return undefined;
  return e.value.toString(utf8 ? 'utf8' : 'latin1').replace(/[\0 ]+$/, '').replace(/^ +/, '');
}

function numbers(e: DicomElement | undefined, little: boolean): number[] {
  if (e === undefined || !Buffer.isBuffer(e.value)) return [];
  const b = e.value;
  const read = (size: number, f: (o: number) => number) => Array.from({ length: Math.floor(b.length / size) }, (_, i) => f(i * size));
  switch (e.vr) {
    case 'US': return read(2, (o) => (little ? b.readUInt16LE(o) : b.readUInt16BE(o)));
    case 'SS': return read(2, (o) => (little ? b.readInt16LE(o) : b.readInt16BE(o)));
    case 'UL': return read(4, (o) => (little ? b.readUInt32LE(o) : b.readUInt32BE(o)));
    case 'SL': return read(4, (o) => (little ? b.readInt32LE(o) : b.readInt32BE(o)));
    case 'FL': return read(4, (o) => (little ? b.readFloatLE(o) : b.readFloatBE(o)));
    case 'FD': return read(8, (o) => (little ? b.readDoubleLE(o) : b.readDoubleBE(o)));
    case 'DS': case 'IS': return (text(e) ?? '').split('\\').map((s) => Number(s.trim())).filter((n) => Number.isFinite(n));
    default: return [];
  }
}

const find = (f: DicomFile, tag: number) => f.dataset.find((e) => e.tag === tag);
const num = (f: DicomFile, keyword: string, fallback: number) => numbers(find(f, tagOf(keyword)), f.littleEndian)[0] ?? fallback;

/** An attribute as Silo lists it: its tag, name, VR, value as text (binary summarised), and whether it identifies. */
export interface DicomAttribute { tag: string; keyword: string; vr: string; value: string; identifying: boolean; depth: number }

export function attributes(f: DicomFile): DicomAttribute[] {
  const utf8 = /ISO_IR 192/.test(text(find(f, 0x00080005)) ?? '');
  const out: DicomAttribute[] = [];
  const walk = (elements: DicomElement[], depth: number, inherited: boolean) => {
    for (const e of elements) {
      const identifying = inherited || isIdentifying(e.tag);
      let value: string;
      if (e.vr === 'SQ') value = `${(e.value as DicomElement[][]).length} items`;
      else if (e.tag === 0x7fe00010) value = e.undefinedLength ? `${(e.value as Buffer[]).length} fragments, compressed` : `${(e.value as Buffer).length} bytes`;
      else if (STRING_VR.has(e.vr)) value = text(e, utf8) ?? '';
      else {
        const n = numbers(e, f.littleEndian);
        value = n.length > 0 && n.length <= 16 ? n.join('\\') : `${Buffer.isBuffer(e.value) ? e.value.length : 0} bytes`;
      }
      out.push({ tag: tagText(e.tag), keyword: keywordOf(e.tag), vr: e.vr, value, identifying, depth });
      if (e.vr === 'SQ') for (const item of e.value as DicomElement[][]) walk(item, depth + 1, identifying);
    }
  };
  walk(f.dataset, 0, false);
  return out;
}

/** The text Silo indexes for search: every attribute that does not identify, by name. */
export function indexText(f: DicomFile): string {
  return attributes(f).filter((a) => !a.identifying && a.depth === 0 && a.tag !== '(7FE0,0010)' && !/bytes$/.test(a.value) && a.value !== '')
    .map((a) => `${a.keyword}: ${a.value}`).join('\n');
}

export interface DicomSummary {
  sopClass: string; modality: string; transferSyntax: string; rows: number; columns: number; frames: number;
  photometric: string; bitsAllocated: number; samplesPerPixel: number;
  /** Whether Silo draws its frames, and why not where it does not. */
  drawable: boolean; notDrawn: string | null;
  /** The file declares its pixels free of burned-in text (BurnedInAnnotation NO). */
  pixelsDeclaredClean: boolean;
}

export function summary(f: DicomFile): DicomSummary {
  const ts = f.transferSyntax;
  const decodable = NATIVE.has(ts) || ts === TS.rle || ts === TS.j2k || ts === TS.j2kLossless || ts === TS.jpegBaseline || ts === TS.jpegExtended;
  const hasPixels = find(f, 0x7fe00010) !== undefined;
  return {
    sopClass: text(find(f, 0x00080016)) ?? '', modality: text(find(f, 0x00080060)) ?? '', transferSyntax: ts,
    rows: num(f, 'Rows', 0), columns: num(f, 'Columns', 0), frames: num(f, 'NumberOfFrames', 1),
    photometric: text(find(f, tagOf('PhotometricInterpretation'))) ?? '', bitsAllocated: num(f, 'BitsAllocated', 0), samplesPerPixel: num(f, 'SamplesPerPixel', 1),
    drawable: decodable && hasPixels, notDrawn: !hasPixels ? 'the file holds no pixel data' : decodable ? null : `its pixels are compressed in a way Silo does not decode (${ts})`,
    pixelsDeclaredClean: text(find(f, tagOf('BurnedInAnnotation'))) === 'NO',
  };
}

// ----------------------------------------------------------------------------- frames

function rleDecode(fragment: Buffer, expected: number): Buffer[] {
  const segments = fragment.readUInt32LE(0);
  const offsets = Array.from({ length: segments }, (_, i) => fragment.readUInt32LE(4 + i * 4));
  return offsets.map((start, i) => {
    const end = i + 1 < segments ? offsets[i + 1]! : fragment.length;
    const out = Buffer.alloc(expected);
    let o = 0;
    for (let p = start; p < end && o < expected;) {
      const n = fragment.readInt8(p++);
      if (n >= 0) { fragment.copy(out, o, p, p + n + 1); o += n + 1; p += n + 1; } else if (n !== -128) { out.fill(fragment[p]!, o, o + 1 - n); o += 1 - n; p += 1; }
    }
    return out;
  });
}

type J2K = { J2KDecoder: new () => { getEncodedBuffer(n: number): Uint8Array; decode(): void; getDecodedBuffer(): Uint8Array; getFrameInfo(): { width: number; height: number; bitsPerSample: number; componentCount: number; isSigned: boolean }; delete(): void } };
let openjpeg: Promise<J2K> | undefined;
async function j2kDecode(codestream: Buffer): Promise<Buffer> {
  openjpeg ??= (async () => {
    const require = createRequire(import.meta.url);
    const factory = require('@cornerstonejs/codec-openjpeg/decodewasmjs') as (o: Record<string, unknown>) => Promise<J2K>;
    return factory({ print: () => undefined, printErr: () => undefined });
  })();
  const decoder = new (await openjpeg).J2KDecoder();
  try {
    decoder.getEncodedBuffer(codestream.length).set(codestream);
    try { decoder.decode(); } catch { throw new DicomError('the JPEG 2000 frame does not decode'); }
    return Buffer.from(decoder.getDecodedBuffer());
  } finally {
    decoder.delete();
  }
}

/** Each frame's compressed bytes: one fragment a frame, or all fragments one frame where there is one frame. */
function frameFragments(fragments: Buffer[], frames: number): Buffer[] {
  const data = fragments.slice(1);
  if (frames === 1) return [Buffer.concat(data)];
  if (data.length === frames) return data;
  // Fragments split across frames: the basic offset table says where each begins.
  const table = fragments[0]!;
  if (table.length >= frames * 4) {
    const starts = Array.from({ length: frames }, (_, i) => table.readUInt32LE(i * 4));
    const all = Buffer.concat(data.map((d) => { const h = Buffer.alloc(8); h.writeUInt32LE(ITEM >>> 0, 0); h.writeUInt32LE(d.length, 4); return Buffer.concat([h, d]); }));
    return starts.map((s, i) => {
      const end = i + 1 < frames ? starts[i + 1]! : all.length;
      const parts: Buffer[] = [];
      for (let p = s; p < end;) { const len = all.readUInt32LE(p + 4); parts.push(all.subarray(p + 8, p + 8 + len)); p += 8 + len; }
      return Buffer.concat(parts);
    });
  }
  throw new DicomError('the frames cannot be told apart in the compressed pixel data');
}

export interface DrawnFrame { contentType: 'image/png' | 'image/jpeg'; bytes: Buffer; window: { centre: number; width: number } | null }

/** A frame drawn for viewing (never for diagnosis): monochrome through the rescale and a window, colour as it is. */
export async function drawFrame(f: DicomFile, frame: number, window?: { centre: number; width: number }): Promise<DrawnFrame> {
  const s = summary(f);
  if (!s.drawable) throw new DicomError(`the frames are not drawn: ${s.notDrawn}`);
  if (frame < 0 || frame >= s.frames) throw new DicomError(`the file has ${s.frames} frames`);
  const pixels = find(f, 0x7fe00010)!;
  const { rows, columns, samplesPerPixel: spp, bitsAllocated: bits } = s;
  const bytesPer = Math.max(1, bits / 8);
  const frameBytes = rows * columns * spp * bytesPer;
  let raw: Buffer;
  if (NATIVE.has(f.transferSyntax)) {
    const all = pixels.value as Buffer;
    raw = all.subarray(frame * frameBytes, (frame + 1) * frameBytes);
    if (raw.length < frameBytes) throw new DicomError('the pixel data ends before the frame');
  } else {
    const compressed = frameFragments(pixels.value as Buffer[], s.frames)[frame]!;
    if (f.transferSyntax === TS.jpegBaseline || f.transferSyntax === TS.jpegExtended) return { contentType: 'image/jpeg', bytes: compressed, window: null };
    if (f.transferSyntax === TS.rle) {
      const segments = rleDecode(compressed, rows * columns);
      raw = Buffer.alloc(frameBytes);
      // Segments: per sample, most significant byte first; written back by pixel, little-endian.
      for (let sample = 0; sample < spp; sample++) {
        for (let byte = 0; byte < bytesPer; byte++) {
          const seg = segments[sample * bytesPer + byte];
          if (seg === undefined) throw new DicomError('an RLE frame has fewer segments than its samples need');
          for (let p = 0; p < rows * columns; p++) raw[(p * spp + sample) * bytesPer + (bytesPer - 1 - byte)] = seg[p]!;
        }
      }
    } else {
      raw = await j2kDecode(compressed);
    }
  }
  const little = f.littleEndian || !NATIVE.has(f.transferSyntax);
  const planar = num(f, 'PlanarConfiguration', 0) === 1 && NATIVE.has(f.transferSyntax);
  const signed = num(f, 'PixelRepresentation', 0) === 1;
  const stored = num(f, 'BitsStored', bits);
  const sample = (p: number, c: number): number => {
    const index = planar ? c * rows * columns + p : p * spp + c;
    const o = index * bytesPer;
    let v = bytesPer === 1 ? raw[o]! : bytesPer === 2 ? (little ? raw.readUInt16LE(o) : raw.readUInt16BE(o)) : (little ? raw.readUInt32LE(o) : raw.readUInt32BE(o));
    v &= stored >= 32 ? 0xffffffff : (2 ** stored) - 1;
    if (signed && v >= 2 ** (stored - 1)) v -= 2 ** stored;
    return v;
  };
  const rgba = new Uint8Array(rows * columns * 4);
  const photometric = s.photometric;
  let usedWindow: DrawnFrame['window'] = null;
  if (photometric === 'RGB' || photometric.startsWith('YBR_FULL')) {
    for (let p = 0; p < rows * columns; p++) {
      let [r, g, b] = [sample(p, 0), sample(p, 1), sample(p, 2)];
      if (photometric.startsWith('YBR_FULL') && NATIVE.has(f.transferSyntax)) {
        const [y, cb, cr] = [r, g, b];
        r = y + 1.402 * (cr - 128); g = y - 0.344136 * (cb - 128) - 0.714136 * (cr - 128); b = y + 1.772 * (cb - 128);
      }
      const shift = Math.max(0, stored - 8);
      rgba.set([r >> shift, g >> shift, b >> shift].map((v) => Math.max(0, Math.min(255, Math.round(v)))), p * 4);
      rgba[p * 4 + 3] = 255;
    }
  } else if (photometric === 'PALETTE COLOR') {
    const lut = (n: 'Red' | 'Green' | 'Blue') => {
      const d = numbers(find(f, tagOf(`${n}PaletteColorLookupTableDescriptor`)), f.littleEndian);
      const data = find(f, tagOf(`${n}PaletteColorLookupTableData`))?.value as Buffer | undefined;
      const entries = d[0] === 0 ? 65536 : d[0] ?? 256;
      const first = d[1] ?? 0;
      const lutBits = d[2] ?? 16;
      return (v: number) => {
        const i = Math.max(0, Math.min(entries - 1, v - first));
        if (data === undefined) return 0;
        const raw16 = lutBits === 8 && data.length === entries ? data[i]! : data.readUInt16LE(Math.min(data.length - 2, i * 2));
        return lutBits === 8 ? raw16 & 0xff : raw16 >> 8;
      };
    };
    const [r, g, b] = [lut('Red'), lut('Green'), lut('Blue')];
    for (let p = 0; p < rows * columns; p++) { const v = sample(p, 0); rgba.set([r(v), g(v), b(v), 255], p * 4); }
  } else {
    const slope = num(f, 'RescaleSlope', 1);
    const intercept = num(f, 'RescaleIntercept', 0);
    const values = new Float64Array(rows * columns);
    let lo = Infinity;
    let hi = -Infinity;
    for (let p = 0; p < rows * columns; p++) { const v = sample(p, 0) * slope + intercept; values[p] = v; if (v < lo) lo = v; if (v > hi) hi = v; }
    const centre = window?.centre ?? numbers(find(f, tagOf('WindowCenter')), f.littleEndian)[0] ?? (lo + hi) / 2;
    const width = Math.max(1, window?.width ?? numbers(find(f, tagOf('WindowWidth')), f.littleEndian)[0] ?? Math.max(1, hi - lo));
    usedWindow = { centre, width };
    const invert = photometric === 'MONOCHROME1';
    for (let p = 0; p < rows * columns; p++) {
      let g = Math.round(((values[p]! - (centre - 0.5)) / (width - 1) + 0.5) * 255);
      g = Math.max(0, Math.min(255, g));
      if (invert) g = 255 - g;
      rgba.set([g, g, g, 255], p * 4);
    }
  }
  return { contentType: 'image/png', bytes: encodePng(columns, rows, rgba), window: usedWindow };
}

// ----------------------------------------------------------------------------- de-identifying and writing

const ROOT = '2.25.';
const IMPLEMENTATION_UID = '2.25.180946587212374839458216734892615478';

/** A UID's replacement, the same for the same UID within one copy. */
function uidMapper(): (uid: string) => string {
  const salt = randomBytes(16);
  const map = new Map<string, string>();
  return (uid) => {
    let out = map.get(uid);
    if (out === undefined) {
      out = ROOT + BigInt(`0x${createHash('sha256').update(salt).update(uid).digest('hex').slice(0, 30)}`).toString();
      map.set(uid, out);
    }
    return out;
  };
}

const DUMMY: Readonly<Record<string, string>> = { PN: 'ANONYMOUS', LO: 'ANONYMOUS', SH: 'ANONYMOUS', CS: 'ANONYMOUS', DA: '19000101', TM: '000000', DT: '19000101000000', AS: '000Y' };
const str = (vr: string, s: string): Buffer => {
  const b = Buffer.from(s, 'latin1');
  return b.length % 2 === 0 ? b : Buffer.concat([b, Buffer.from(vr === 'UI' ? [0] : [0x20])]);
};

export interface Deidentified { bytes: Buffer; removed: number; emptied: number; replacedUids: number; note: string | null }

/** A de-identified copy (Basic Profile), in explicit VR little endian, or the file's own compressed transfer syntax. */
export function deidentify(f: DicomFile): Deidentified {
  if (!f.littleEndian) throw new DicomError('a big-endian file is not de-identified: Silo writes little endian, and does not convert pixel data');
  const map = uidMapper();
  let removed = 0;
  let emptied = 0;
  let replacedUids = 0;
  const clean = (elements: DicomElement[]): DicomElement[] => elements.flatMap((e): DicomElement[] => {
    if (isPrivate(e.tag) || isCurveOrOverlay(e.tag)) { removed += 1; return []; }
    const action = PROFILE.get(e.tag);
    if (action === 'X') { removed += 1; return []; }
    if (action === 'Z') { emptied += 1; return [{ tag: e.tag, vr: e.vr, value: e.vr === 'SQ' ? [] : Buffer.alloc(0) }]; }
    if (action === 'D') { emptied += 1; return [{ tag: e.tag, vr: e.vr, value: str(e.vr, DUMMY[e.vr] ?? '') }]; }
    if (action === 'U' && e.vr === 'UI' && Buffer.isBuffer(e.value)) {
      replacedUids += 1;
      return [{ tag: e.tag, vr: 'UI', value: str('UI', (text(e) ?? '').split('\\').map(map).join('\\')) }];
    }
    if (e.vr === 'SQ') return [{ ...e, value: (e.value as DicomElement[][]).map(clean) }];
    return [e];
  });
  const dataset = clean(f.dataset).filter((e) => e.tag !== 0x00120062 && e.tag !== 0x00120063 && e.tag !== 0x00120064);
  const code = (tag: number, vr: string, value: string): DicomElement => ({ tag, vr, value: str(vr, value) });
  dataset.push(code(0x00120062, 'CS', 'YES'), code(0x00120063, 'LO', 'Basic Application Level Confidentiality Profile (Silo)'),
    { tag: 0x00120064, vr: 'SQ', value: [[code(0x00080100, 'SH', '113100'), code(0x00080102, 'SH', 'DCM'), code(0x00080104, 'LO', 'Basic Application Confidentiality Profile')]] });
  dataset.sort((a, b) => a.tag - b.tag);
  const sopClass = text(dataset.find((e) => e.tag === 0x00080016)) ?? text(f.meta.find((e) => e.tag === 0x00020002)) ?? '';
  const sopInstance = text(dataset.find((e) => e.tag === 0x00080018)) ?? map('missing');
  const ts = NATIVE.has(f.transferSyntax) ? TS.explicitLE : f.transferSyntax;
  const metaBody = Buffer.concat([
    element({ tag: 0x00020001, vr: 'OB', value: Buffer.from([0, 1]) }), element(code(0x00020002, 'UI', sopClass)), element(code(0x00020003, 'UI', sopInstance)),
    element(code(0x00020010, 'UI', ts)), element(code(0x00020012, 'UI', IMPLEMENTATION_UID)), element(code(0x00020013, 'SH', 'SILO')),
  ]);
  const groupLength = Buffer.alloc(4);
  groupLength.writeUInt32LE(metaBody.length);
  const bytes = Buffer.concat([Buffer.alloc(128), Buffer.from('DICM', 'latin1'), element({ tag: 0x00020000, vr: 'UL', value: groupLength }), metaBody, ...dataset.map(element)]);
  const note = summary(f).pixelsDeclaredClean ? null
    : 'the file does not declare its pixels free of burned-in text (BurnedInAnnotation NO): text in the image itself is not cleaned';
  return { bytes, removed, emptied, replacedUids, note };
}

/** An element in explicit VR little endian; a sequence, and encapsulated pixel data, with undefined length. */
function element(e: DicomElement): Buffer {
  const head = (vr: string, length: number) => {
    const long = LONG_VR.has(vr);
    const h = Buffer.alloc(long ? 12 : 8);
    h.writeUInt16LE(e.tag >>> 16, 0); h.writeUInt16LE(e.tag & 0xffff, 2); h.write(vr, 4, 'latin1');
    if (long) h.writeUInt32LE(length >>> 0, 8); else h.writeUInt16LE(length, 6);
    return h;
  };
  const itemHead = (tag: number, length: number) => { const h = Buffer.alloc(8); h.writeUInt16LE(tag >>> 16, 0); h.writeUInt16LE(tag & 0xffff, 2); h.writeUInt32LE(length >>> 0, 4); return h; };
  if (e.vr === 'SQ') {
    const items = (e.value as DicomElement[][]).map((item) => Buffer.concat([itemHead(ITEM, 0xffffffff), ...item.map(element), itemHead(ITEM_END, 0)]));
    return Buffer.concat([head('SQ', 0xffffffff), ...items, itemHead(SEQUENCE_END, 0)]);
  }
  if (e.undefinedLength === true && Array.isArray(e.value)) {
    const fragments = (e.value as Buffer[]).map((b) => Buffer.concat([itemHead(ITEM, b.length + (b.length % 2)), b, Buffer.alloc(b.length % 2)]));
    return Buffer.concat([head(e.vr === 'OW' ? 'OB' : e.vr, 0xffffffff), ...fragments, itemHead(SEQUENCE_END, 0)]);
  }
  let value = e.value as Buffer;
  // An implicit file's unknown attribute is written as UN, as the standard has it.
  const vr = e.vr;
  if (value.length % 2 === 1) value = Buffer.concat([value, Buffer.from([STRING_VR.has(vr) && vr !== 'UI' ? 0x20 : 0])]);
  if (!LONG_VR.has(vr) && value.length > 0xffff) return Buffer.concat([head('UN', value.length), value]);
  return Buffer.concat([head(vr, value.length), value]);
}
