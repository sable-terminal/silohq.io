'use client';

// Exporting a document in the format a person picks (D358): PDF, Word, PowerPoint, a web page,
// rich text, plain text, or an email to send on with the PDF attached. Every format carries the
// document's markings. The caller runs the export; this asks which format and says where it went.

import { useState, type FormEvent } from 'react';
import { Button } from './button.component.tsx';
import { Dialog } from './dialog.component.tsx';
import { FormActions, SelectField } from './field.component.tsx';
import { ErrorMessage } from './states.component.tsx';
import type { Blocked } from '../data/query.data.ts';

export const DOCUMENT_FORMATS = [
  { value: 'pdf', label: 'PDF' }, { value: 'docx', label: 'Word (.docx)' }, { value: 'pptx', label: 'PowerPoint (.pptx)' },
  { value: 'html', label: 'Web page (.html)' }, { value: 'rtf', label: 'Rich text (.rtf)' }, { value: 'txt', label: 'Plain text (.txt)' },
  { value: 'eml', label: 'Email to send on (.eml, the PDF attached)' },
] as const;
export type DocumentFormat = (typeof DOCUMENT_FORMATS)[number]['value'];

export function DocumentExportDialog({ what, pending, blocked, error, onExport, onClose }: {
  what: string; pending: boolean; blocked?: Blocked | undefined; error: unknown;
  onExport: (format: DocumentFormat) => Promise<boolean>; onClose: () => void;
}) {
  const [format, setFormat] = useState<DocumentFormat>('pdf');
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (await onExport(format)) onClose();
  };
  return (
    <Dialog open onClose={onClose} title={`Export ${what} to Files`} size="sm" busy={pending}
      description="Read for you now and kept as a file, with the markings of what it read in every format.">
      <form onSubmit={submit}>
        <SelectField label="As" value={format} onChange={(e) => setFormat(e.target.value as DocumentFormat)} options={[...DOCUMENT_FORMATS]} />
        {error !== undefined ? <ErrorMessage error={error} /> : null}
        <FormActions><Button onClick={onClose}>Cancel</Button><Button type="submit" variant="primary" pending={pending} blocked={blocked}>Export</Button></FormActions>
      </form>
    </Dialog>
  );
}
