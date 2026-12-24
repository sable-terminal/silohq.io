// Developer Mode, DM7 (ENG-728; docs/siloDeveloperMode.doc.md 2.9): Silo's SDKs as the cell serves them, each a
// .tar.gz of its files under one folder, generated from the OpenAPI document of the routes this gateway serves, at
// this Silo's address. Nothing is fetched to make them, so an air-gapped cell serves its own. Publishing them to npm,
// PyPI, crates.io or as a Go module is outward-facing and waits for Tommy.

import { tarGzip } from '../../utils/tar.util.ts';
import { goFiles } from './sdkGo.service.ts';
import { sdkModel, type SdkModel } from './sdkModel.service.ts';
import { pythonFiles } from './sdkPython.service.ts';
import { rustFiles } from './sdkRust.service.ts';
import { typescriptFiles } from './sdkTypescript.service.ts';

export const SDK_LANGUAGES = ['typescript', 'python', 'go', 'rust'] as const;
export type SdkLanguage = (typeof SDK_LANGUAGES)[number];

/** Each language's files, from the model. */
export function sdkFiles(model: SdkModel, language: SdkLanguage): { path: string; body: string }[] {
  switch (language) {
    case 'typescript': return typescriptFiles(model);
    case 'python': return pythonFiles(model);
    case 'go': return goFiles(model);
    case 'rust': return rustFiles(model);
  }
}

/** The folder an SDK's files are under, and its archive's name. */
export const sdkFolder = (language: SdkLanguage, version: string): string => `silo-sdk-${language}-${version}`;

/** One SDK as a .tar.gz, its files under its folder. */
export function sdkArchive(model: SdkModel, language: SdkLanguage, modifiedAt: Date): { name: string; body: Buffer } {
  const folder = sdkFolder(language, model.version);
  const files = sdkFiles(model, language).map((f) => ({ path: `${folder}/${f.path}`, body: Buffer.from(f.body, 'utf8') }));
  return { name: `${folder}.tar.gz`, body: tarGzip(files, modifiedAt) };
}

export { sdkModel };
