'use client';

// Exporting what Ask built (ENG-861; Tommy, 31 Dec 2026: "claude can open a doc editor to build spreadsheets or export
// images etc as PDFs DOCX PPTX i want it to be able to do this too"). From a tile or its editor, straight into Files: a
// document (PDF, Word, PowerPoint, a web page) through the report it is kept as, a spreadsheet (Excel) through the
// workbook it is kept as. Both are the governed exports Silo already has (D358): read for the exporter now, every one
// carrying the markings of what it read, recorded in the audit log. Kept once, then brought up to date, never copied.
// A chart is kept as a picture too: an SVG Silo draws, or a PNG this browser draws from that SVG (its markings at its
// head and foot, as Silo printed them), filed only if those are still the answer's markings.

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api } from '../../api/client.api.ts';
import { useToast } from '../../components/toast.component.tsx';
import { useMutation } from '../../data/query.data.ts';
import { hrefWith } from '../../utils/href.util.ts';

export type AskExportFormat = 'pdf' | 'docx' | 'pptx' | 'html' | 'xlsx' | 'png' | 'svg';

export const ASK_EXPORTS: readonly { format: AskExportFormat; label: string; icon: 'document' | 'table' | 'globe' | 'image' }[] = [
  { format: 'pdf', label: 'PDF', icon: 'document' },
  { format: 'docx', label: 'Word (.docx)', icon: 'document' },
  { format: 'pptx', label: 'PowerPoint (.pptx)', icon: 'document' },
  { format: 'xlsx', label: 'Excel (.xlsx)', icon: 'table' },
  { format: 'html', label: 'Web page (.html)', icon: 'globe' },
  { format: 'png', label: 'Picture (.png)', icon: 'image' },
  { format: 'svg', label: 'Picture (.svg)', icon: 'image' },
];

/** A whole document's formats: a picture is of one chart, so it is offered where there is one. */
export const DOCUMENT_EXPORTS = ASK_EXPORTS.filter((x) => x.format !== 'png' && x.format !== 'svg');

/** A picture drawn in this browser from Silo's SVG, at twice its size for a sharp print, as base64 PNG. */
async function pngOf(svg: string, width: number, height: number): Promise<string> {
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
  try {
    const image = new Image();
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error("The picture couldn't be drawn."));
      image.src = url;
    });
    const canvas = document.createElement('canvas');
    canvas.width = width * 2;
    canvas.height = height * 2;
    const g = canvas.getContext('2d');
    if (g === null) throw new Error("The picture couldn't be drawn.");
    g.scale(2, 2);
    g.drawImage(image, 0, 0, width, height);
    const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b === null ? reject(new Error("The picture couldn't be drawn.")) : resolve(b)), 'image/png'));
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(binary);
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Export what Ask made, by its artifact, in a format; and keep it as a workbook to work on as a spreadsheet. */
export function useAskExport(): {
  /** sequence: for a picture, the answer it is of (the artifact's first answer when not given). */
  exportAs: (artifactId: string, format: AskExportFormat, sequence?: number) => Promise<void>;
  asSheet: (artifactId: string) => Promise<string | undefined>;
  pending: boolean;
  error: unknown;
} {
  const router = useRouter();
  const say = useToast();
  const keep = useMutation('keepAskArtifact', { invalidates: ['listAskArtifacts', 'readAskArtifact', 'listReports', 'listWorkbooks'] });
  const report = useMutation('exportReport', { invalidates: ['listFiles'] });
  const workbook = useMutation('exportWorkbook', { invalidates: ['listFiles'] });
  const keepPicture = useMutation('keepAskPicture', { invalidates: ['listFiles'] });
  const [drawing, setDrawing] = useState<{ pending: boolean; error: unknown }>({ pending: false, error: undefined });

  const opened = (file: { id: string; name: string }) =>
    say(`Exported to Files as ${file.name}`, { action: { label: 'Open it', onSelect: () => router.push(hrefWith('/files/all/', { file: file.id }) as never) } });

  const picture = async (artifactId: string, format: 'png' | 'svg', sequence: number | undefined): Promise<void> => {
    setDrawing({ pending: true, error: undefined });
    try {
      const made = await api.call('readAskArtifact', { params: { artifactId } });
      const block = made.blocks.find((b) => b.kind === 'answer' && (sequence === undefined || b.sequence === sequence));
      if (block === undefined) throw new Error('There is no answer here to draw.');
      let printed: string[] | undefined;
      let content: string | undefined;
      if (format === 'png') {
        const drawn = await api.call('drawAskPicture', { params: { artifactId }, body: { blockId: block.id } });
        if (drawn.outcome === 'not_drawn') throw new Error(drawn.reason);
        content = await pngOf(drawn.svg, drawn.width, drawn.height);
        printed = drawn.markings.map((m) => m.id);
      }
      setDrawing({ pending: false, error: undefined });
      const out = await keepPicture.run({ params: { artifactId }, body: { blockId: block.id, format, ...(content === undefined ? {} : { content, printedMarkingIds: printed }) } });
      if (out.ok) opened(out.data.file);
    } catch (error) {
      setDrawing({ pending: false, error });
    }
  };

  const asSheet = async (artifactId: string): Promise<string | undefined> => {
    const kept = await keep.run({ params: { artifactId }, body: { as: 'workbook' } });
    return kept.ok ? kept.data.kept.id : undefined;
  };

  const exportAs = async (artifactId: string, format: AskExportFormat, sequence?: number): Promise<void> => {
    if (format === 'png' || format === 'svg') return picture(artifactId, format, sequence);
    const kept = await keep.run({ params: { artifactId }, body: { as: format === 'xlsx' ? 'workbook' : 'report' } });
    if (!kept.ok) return;
    const out = format === 'xlsx'
      ? await workbook.run({ params: { workbookId: kept.data.kept.id }, body: {} })
      : await report.run({ params: { reportId: kept.data.kept.id }, body: { format } });
    if (!out.ok) return;
    opened(out.data.file);
  };

  return {
    exportAs, asSheet,
    pending: keep.pending || report.pending || workbook.pending || keepPicture.pending || drawing.pending,
    error: keep.error ?? report.error ?? workbook.error ?? keepPicture.error ?? drawing.error,
  };
}
