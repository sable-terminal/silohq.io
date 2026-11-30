// What a document is exported as (D358): the formats a report, a process analysis and a dashboard
// are written in, and the body each export takes. Its own module, so the workspace contracts that
// share it do not import one another.

import { z } from 'zod';

/** Every format a document is exported in: PDF, Word, PowerPoint, HTML, RTF, plain text and an email message. */
export const DOCUMENT_FORMATS = ['pdf', 'docx', 'pptx', 'html', 'rtf', 'txt', 'eml'] as const;
export const documentExportBody = z.strictObject({ folderId: z.uuid().optional(), format: z.enum(DOCUMENT_FORMATS).default('pdf') });
