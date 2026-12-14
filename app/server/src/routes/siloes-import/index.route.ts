// siloes-import (catalogue; spec 68, 70.7): file intake, structuring definitions and
// extraction, including the document carve-out.

import * as c from '../../contracts/siloes/import.contract.ts';
import * as fd from '../../contracts/siloes/fileDicom.contract.ts';
import { importController } from '../../controllers/siloes-import/import.controller.ts';
import { seriesController } from '../../controllers/siloes-import/series.controller.ts';
import { fileTextController } from '../../controllers/siloes-import/fileText.controller.ts';
import * as ft from '../../contracts/siloes/fileText.contract.ts';
import * as fr from '../../contracts/siloes/fileRaster.contract.ts';
import { fileRasterController } from '../../controllers/siloes-import/fileRaster.controller.ts';
import { createOcr, type OcrEngine } from '../../infra/ocr.infra.ts';
import * as se from '../../contracts/siloes/series.contract.ts';
import { cellLocation } from '../../infra/bigquery.infra.ts';
import { route } from '../../infra/http.infra.ts';
import { createObjectStore, type ObjectStore } from '../../infra/objectStorage.infra.ts';
import { defineService } from '../../infra/service.infra.ts';
import { AppError } from '../../utils/errors.util.ts';
import { importWorkers } from '../../workers/siloes-import/import.worker.ts';
import { keptFilesStore, remoteSiloFiles } from '../../services/siloes-capture/keptFiles.service.ts';

/**
 * schedule: false runs no worker (tests drive them); 'files' runs only what reads stored files
 * (their text, transcripts and map tiles), for a cell with no warehouse to load into; 'local' everything but metering,
 * for npm run try's stand-in warehouse (D400).
 */
export function createSiloesImportService(options: { store?: ObjectStore; schedule?: boolean | 'files' | 'local'; now?: () => number; ocr?: OcrEngine } = {}) {
  return defineService({
    name: 'siloes-import',
    needs: { postgres: ['control'], redis: ['data'] },
    async create(deps) {
      const config = deps.config.siloes;
      if (config.storagePricePerGibMonth === undefined) {
        throw new AppError('configuration', 'Import metering needs the region\'s storage price', { code: 'config.siloes_prices' });
      }
      const storage = deps.config.objectStorage;
      if (options.store === undefined && storage?.siloesBucket === undefined) {
        throw new AppError('configuration', 'Import needs the siloes bucket (OBJECT_BUCKET_SILOES)', { code: 'config.siloes_storage' });
      }
      // D326: a Silo's files kept in the organisation's own bucket or SFTP server are sent there, through connect-runtime.
      const store = keptFilesStore(options.store ?? await createObjectStore(storage!), { databases: deps.databases, run: remoteSiloFiles(deps.services) });
      const shared = {
        databases: deps.databases, services: deps.services, logger: deps.logger, store,
        location: deps.config.bigQuery?.location ?? cellLocation(deps.config.cell.id, deps.config.cell.residency),
        maxFileBytes: config.importMaxFileBytes, loadRows: deps.config.bigqueryJobs.importMaxRows, now: options.now ?? Date.now,
        // D313: the cell's own OCR, its models from local files (nothing fetched).
        ocr: options.ocr ?? createOcr({ languages: config.ocrLanguages, ...(config.ocrLangPath === undefined ? {} : { langPath: config.ocrLangPath }) }),
        // D318: the longest recording transcribed.
        maxRecordingMs: config.transcriptionMaxMinutes * 60_000,
      };
      const h = importController(shared);
      const series = seriesController(shared);
      const texts = fileTextController(shared);
      const rasters = fileRasterController(shared);
      return {
        routes: [
          route(c.createImportSilo, h.createImportSilo), route(c.acknowledgeCarveout, h.acknowledgeCarveout), route(c.releaseOwnSilo, h.releaseOwnSilo), route(c.publishDefinition, h.publishDefinition),
          route(c.listDefinitions, h.listDefinitions), route(c.listPrebuiltDefinitions, h.listPrebuiltDefinitions), route(c.draftDefinition, h.draftDefinition), route(c.createSource, h.createSource), route(c.listSources, h.listSources), route(c.uploadFile, h.uploadFile), route(c.beginUpload, h.beginUpload), route(c.completeUpload, h.completeUpload),
          route(c.rebuildImportSilo, h.rebuildImportSilo), route(c.listFiles, h.listFiles), route(c.readFileWith, h.readFileWith), route(c.getExtraction, h.getExtraction), route(c.readRecordExtractions, h.readRecordExtractions), route(c.listExtractions, h.listExtractions),
          route(c.confirmExtraction, h.confirmExtraction), route(c.storeFilesUpload, h.storeFilesUpload), route(c.readFilesUpload, h.readFilesUpload), route(c.getFilesUpload, h.getFilesUpload),
          route(c.beginFilesUpload, h.beginFilesUpload), route(c.completeFilesUpload, h.completeFilesUpload), route(c.signFilesUploadRead, h.signFilesUploadRead),
          route(c.checkFilesSilo, h.checkFilesSilo), route(c.openMediaUpload, h.openMediaUpload), route(c.checkSiloStores, h.checkSiloStores),
          // D311: series Siloes.
          route(se.createSeriesSilo, series.createSeriesSilo), route(se.appendSeriesPoints, series.appendSeriesPoints),
          route(se.readSeriesSiloTotals, series.readSeriesSiloTotals),
          // D313: files' text.
          route(ft.matchFileTexts, texts.matchFileTexts), route(ft.readFileTextPassages, texts.readFileTextPassages), route(ft.readFileText, texts.readFileText),
          // D316: rasters' map tiles and elevation.
          route(fr.getFileRaster, rasters.getFileRaster), route(fr.readFileTile, rasters.readFileTile), route(fr.readFileElevation, rasters.readFileElevation), route(fr.convertSiloFile, rasters.convertSiloFile),
          route(fd.getFileDicom, rasters.getFileDicom), route(fd.readFileDicomFrame, rasters.readFileDicomFrame),
        ],
        // The OCR's worker thread stops with the service (an engine passed in is its owner's).
        close: async () => { if (options.ocr === undefined) await shared.ocr.close(); },
        workers: options.schedule === false ? [] : importWorkers(shared, {
          processSeconds: config.importProcessSeconds, meteringSeconds: deps.config.bigqueryJobs.meteringIntervalSeconds,
          pricePerGibMonth: config.storagePricePerGibMonth, textSeconds: config.textSeconds,
        }).filter((w) => (options.schedule === 'files' ? w.name === 'import-text' || w.name === 'import-raster'
          : options.schedule === 'local' ? w.name !== 'import-metering' : true)),
      };
    },
  });
}

export const service = createSiloesImportService();
