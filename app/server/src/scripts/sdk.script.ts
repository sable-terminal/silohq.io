// One of Silo's SDKs (Developer Mode, DM7, ENG-728), written to a folder from this route table, as the cell serves it
// at /api/v1/sdks/<language>: for building Silo's CLI on the Go SDK (cliBuild.script.ts), and for trying an SDK
// without a running Silo.
//
// Usage: node src/scripts/sdk.script.ts <typescript|python|go|rust> <folder> [--origin https://acme.silohq.io]
//        The folder is replaced. --origin is the Silo the SDK talks to unless told otherwise (default http://localhost).

import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PUBLIC_ROUTES } from '../contracts/gateway/routeTable.contract.ts';
import { SIDE_ENDPOINTS } from '../contracts/gateway/sideEndpoints.contract.ts';
import { openApiDocument } from '../services/gateway/openApi.service.ts';
import { SDK_LANGUAGES, sdkFiles, sdkModel, type SdkLanguage } from '../services/gateway/sdks.service.ts';

/** Writes the SDK for language into folder, replacing what was there; the number of files written. */
export function writeSdk(language: SdkLanguage, folder: string, origin = 'http://localhost'): number {
  const files = sdkFiles(sdkModel(openApiDocument(PUBLIC_ROUTES, origin, SIDE_ENDPOINTS)), language);
  rmSync(folder, { recursive: true, force: true });
  for (const file of files) {
    const at = path.join(folder, file.path);
    mkdirSync(path.dirname(at), { recursive: true });
    writeFileSync(at, file.body);
  }
  return files.length;
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [language, folder] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
  const originAt = process.argv.indexOf('--origin');
  if (language === undefined || folder === undefined || !(SDK_LANGUAGES as readonly string[]).includes(language)) {
    process.stderr.write(`usage: node src/scripts/sdk.script.ts <${SDK_LANGUAGES.join('|')}> <folder> [--origin <url>]\n`);
    process.exit(2);
  }
  const written = writeSdk(language as SdkLanguage, path.resolve(folder), originAt > 0 ? process.argv[originAt + 1] : undefined);
  process.stdout.write(`wrote the ${language} SDK to ${path.relative(process.cwd(), path.resolve(folder)) || '.'} (${written} files)\n`);
}
