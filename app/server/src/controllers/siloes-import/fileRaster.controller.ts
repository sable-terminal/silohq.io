// Rasters' map tiles and elevation (D316), and DICOM images (D359): thin, over services/siloes-import/fileRaster.service.ts and fileDicom.service.ts.

import type * as c from '../../contracts/siloes/fileRaster.contract.ts';
import type { RouteHandlers } from '../../infra/http.infra.ts';
import type { ImportDeps } from '../../services/siloes-import/import.service.ts';
import { convertSiloFile, getFileRaster, readFileElevation, readFileTile } from '../../services/siloes-import/fileRaster.service.ts';
import type * as d from '../../contracts/siloes/fileDicom.contract.ts';
import { getFileDicom, readFileDicomFrame } from '../../services/siloes-import/fileDicom.service.ts';

export function fileRasterController(deps: ImportDeps): {
  getFileRaster: RouteHandlers<typeof c.getFileRaster>;
  readFileTile: RouteHandlers<typeof c.readFileTile>;
  readFileElevation: RouteHandlers<typeof c.readFileElevation>;
  convertSiloFile: RouteHandlers<typeof c.convertSiloFile>;
  getFileDicom: RouteHandlers<typeof d.getFileDicom>;
  readFileDicomFrame: RouteHandlers<typeof d.readFileDicomFrame>;
} {
  return {
    getFileRaster: { handle: (input, ctx) => getFileRaster(deps, ctx, input.params.siloFileId) },
    readFileTile: { handle: (input, ctx) => readFileTile(deps, ctx, input.params.siloFileId, input.params.z, input.params.x, input.params.y) },
    readFileElevation: { handle: (input, ctx) => readFileElevation(deps, ctx, input.params.siloFileId, input.body) },
    convertSiloFile: { handle: (input, ctx) => convertSiloFile(deps, ctx, input.params.siloFileId, input.body.format) },
    // D359: a DICOM image's attributes and frames.
    getFileDicom: { handle: (input, ctx) => getFileDicom(deps, ctx, input.params.siloFileId) },
    readFileDicomFrame: { handle: (input, ctx) => readFileDicomFrame(deps, ctx, input.params.siloFileId, input.params.frame, input.query) },
  };
}
