// DICOM medical images (D359): a Silo file's attributes and frames, read from the file itself for a
// person who may read it now (the Silo open, every marking held). Nothing read is kept.

import { DICOM_NOTICE, type DicomView } from '../../contracts/siloes/fileDicom.contract.ts';
import type { ObjectKey } from '../../infra/objectStorage.infra.ts';
import { AppError } from '../../utils/errors.util.ts';
import { attributes, DicomError, drawFrame, isDicom, readDicom, summary, type DicomFile } from '../../utils/dicom.util.ts';
import type { Context } from '../siloes-capture/deps.service.ts';
import { readable } from './fileRaster.service.ts';
import type { ImportDeps } from './import.service.ts';

async function dicomOf(deps: ImportDeps, ctx: Context, siloFileId: string): Promise<DicomFile> {
  const { file } = await readable(deps, ctx, siloFileId);
  const bytes = await deps.store.get('siloes', file.objectStoreKey as ObjectKey);
  if (!isDicom(bytes)) throw new AppError('validation', 'the file is not a DICOM image', { code: 'import.not_dicom' });
  try {
    return readDicom(bytes);
  } catch (error) {
    if (error instanceof DicomError) throw new AppError('validation', `the DICOM file cannot be read: ${error.message}`, { code: 'import.dicom_unreadable' });
    throw error;
  }
}

export async function getFileDicom(deps: ImportDeps, ctx: Context, siloFileId: string): Promise<DicomView> {
  const f = await dicomOf(deps, ctx, siloFileId);
  return { notice: DICOM_NOTICE, summary: summary(f), attributes: attributes(f) };
}

export async function readFileDicomFrame(deps: ImportDeps, ctx: Context, siloFileId: string, frame: number, window: { centre?: number | undefined; width?: number | undefined }) {
  const f = await dicomOf(deps, ctx, siloFileId);
  try {
    const drawn = await drawFrame(f, frame, window.centre === undefined || window.width === undefined ? undefined : { centre: window.centre, width: window.width });
    return { notice: DICOM_NOTICE as typeof DICOM_NOTICE, contentType: drawn.contentType, content: drawn.bytes.toString("base64"), window: drawn.window };
  } catch (error) {
    if (error instanceof DicomError) throw new AppError('validation', error.message, { code: 'import.dicom_not_drawn' });
    throw error;
  }
}
