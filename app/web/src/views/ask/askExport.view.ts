'use client';

// Exporting what Ask built (ENG-861; Tommy, 31 Dec 2026: "claude can open a doc editor to build spreadsheets or export
// images etc as PDFs DOCX PPTX i want it to be able to do this too"). From a tile or its editor, straight into Files: a
// document (PDF, Word, PowerPoint, a web page) through the report it is kept as, a spreadsheet (Excel) through the
// workbook it is kept as. Both are the governed exports Silo already has (D358): read for the exporter now, every one
// carrying the markings of what it read, recorded in the audit log. Kept once, then brought up to date, never copied.

import { useRouter } from 'next/navigation';
import { useToast } from '../../components/toast.component.tsx';
import { useMutation } from '../../data/query.data.ts';
import { hrefWith } from '../../utils/href.util.ts';

export type AskExportFormat = 'pdf' | 'docx' | 'pptx' | 'html' | 'xlsx';

export const ASK_EXPORTS: readonly { format: AskExportFormat; label: string; icon: 'document' | 'table' | 'globe' }[] = [
  { format: 'pdf', label: 'PDF', icon: 'document' },
  { format: 'docx', label: 'Word (.docx)', icon: 'document' },
  { format: 'pptx', label: 'PowerPoint (.pptx)', icon: 'document' },
  { format: 'xlsx', label: 'Excel (.xlsx)', icon: 'table' },
  { format: 'html', label: 'Web page (.html)', icon: 'globe' },
];

/** Export what Ask made, by its artifact, in a format; and keep it as a workbook to work on as a spreadsheet. */
export function useAskExport(): {
  exportAs: (artifactId: string, format: AskExportFormat) => Promise<void>;
  asSheet: (artifactId: string) => Promise<string | undefined>;
  pending: boolean;
  error: unknown;
} {
  const router = useRouter();
  const say = useToast();
  const keep = useMutation('keepAskArtifact', { invalidates: ['listAskArtifacts', 'readAskArtifact', 'listReports', 'listWorkbooks'] });
  const report = useMutation('exportReport', { invalidates: ['listFiles'] });
  const workbook = useMutation('exportWorkbook', { invalidates: ['listFiles'] });

  const asSheet = async (artifactId: string): Promise<string | undefined> => {
    const kept = await keep.run({ params: { artifactId }, body: { as: 'workbook' } });
    return kept.ok ? kept.data.kept.id : undefined;
  };

  const exportAs = async (artifactId: string, format: AskExportFormat): Promise<void> => {
    const kept = await keep.run({ params: { artifactId }, body: { as: format === 'xlsx' ? 'workbook' : 'report' } });
    if (!kept.ok) return;
    const out = format === 'xlsx'
      ? await workbook.run({ params: { workbookId: kept.data.kept.id }, body: {} })
      : await report.run({ params: { reportId: kept.data.kept.id }, body: { format } });
    if (!out.ok) return;
    const file = out.data.file;
    say(`Exported to Files as ${file.name}`, { action: { label: 'Open it', onSelect: () => router.push(hrefWith('/files/all/', { file: file.id }) as never) } });
  };

  return {
    exportAs, asSheet,
    pending: keep.pending || report.pending || workbook.pending,
    error: keep.error ?? report.error ?? workbook.error,
  };
}
