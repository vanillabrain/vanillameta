import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Download, FileSpreadsheet, FileText, LucideIcon, Presentation, Printer } from 'lucide-react';
import { AiArtifactDetail, AiArtifactKind } from '@/api/aiArtifactService';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { EXCEL_MIME, excelFile, excelTable } from './artifactExcel';
import DownloadDesign from './design/DownloadDesign';
import { artifactSlides, PPTX_MIME, pptxFile } from './artifactPptx';
import { DOCX_MIME, wordFile } from './artifactWord';
import { exportFileName, saveFile } from './exportFile';
import type { MarkdownTree } from './parseMarkdown';
import { readMarkdown } from './readMarkdown';
import type { SeenSheet } from './sheet/seenSheet';
import { readDeck } from './slides/deck';
import { drawnDeck, printDeck } from './slides/drawnDeck';

const treeOf = (markdown: string) =>
  new Promise<MarkdownTree>((resolve, reject) => {
    readMarkdown(markdown, answer => ('tree' in answer ? resolve(answer.tree) : reject(answer.error)));
  });

const blobOf = (file: Uint8Array, type: string) => new Blob([file as BlobPart], { type });

type Extension = 'xlsx' | 'docx' | 'pptx';
type Exports = Partial<Record<Extension, () => Blob | Promise<Blob>>> & { pdf?: () => void };
const FILES: [Extension, LucideIcon, string][] = [
  ['xlsx', FileSpreadsheet, 'aiArtifact.export.excel'],
  ['docx', FileText, 'aiArtifact.export.word'],
  ['pptx', Presentation, 'aiArtifact.export.pptx'],
];

/** Made in the browser from what is already on the screen, so it needs no right beyond reading the artifact. */
export default function ExportArtifact({
  artifact,
  disabled,
  seen,
  board = null,
}: {
  artifact: Pick<AiArtifactDetail, 'kind' | 'title' | 'content'> & Partial<Pick<AiArtifactDetail, 'images'>>;
  /** While something else is on the screen: printing prints what is seen. */
  disabled?: boolean;
  /** A sheet as this person looks at it, once its values are there. */
  seen?: { sheet: () => SeenSheet } | null;
  /** The board of a design that is looked at. */
  board?: string | null;
}) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const { kind, title, content, images = {} } = artifact;

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setFailed(false);
    try {
      await work();
    } catch {
      setFailed(true);
    }
    setBusy(false);
  };
  const save = (make: () => Blob | Promise<Blob>, extension: string) =>
    run(async () => saveFile(await make(), exportFileName(title, extension)));
  const category = t('aiArtifact.category');
  const powerPoint = (tree?: MarkdownTree) => blobOf(pptxFile(artifactSlides(artifact, { tree, category })), PPTX_MIME);
  const markdownTree = () => treeOf(String(content.markdown));
  const deck = () => readDeck(String(content.html));
  // After the menu has closed: the print window stops the page.
  const print = () => void setTimeout(() => window.print(), 200);
  const all: Record<AiArtifactKind, Exports> = {
    // A web page runs in a frame that may not open the print window.
    html: {},
    document: {
      docx: async () => blobOf(wordFile(await markdownTree(), { title, images }), DOCX_MIME),
      pptx: async () => powerPoint(await markdownTree()),
      pdf: print,
    },
    sheet: {
      xlsx: () => {
        const sheet = seen?.sheet();
        if (!sheet) throw new Error('No values yet');
        return blobOf(excelFile(title, sheet, sheet.values, sheet.live, sheet.amounts), EXCEL_MIME);
      },
      pdf: print,
    },
    chart: {
      xlsx: () => blobOf(excelFile(title, excelTable(artifact, category)), EXCEL_MIME),
      pptx: () => powerPoint(),
      pdf: print,
    },
    // Boards are chosen one by one, in a dialog of their own.
    design: {},
    slides: {
      pptx: async () => blobOf(pptxFile(await drawnDeck(deck(), images)), PPTX_MIME),
      pdf: () => void run(() => printDeck(deck(), images, title)),
    },
  };
  if (kind === 'design') return <DownloadDesign artifact={artifact} board={board} disabled={disabled} />;
  const { pdf, ...files } = all[kind];
  if (!pdf && !Object.keys(files).length) return null;
  const waits = disabled || (kind === 'sheet' && !seen);

  return (
    <>
      {failed && (
        <span role="alert" className="text-sm text-destructive">
          {t('aiArtifact.export.failed')}
        </span>
      )}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            disabled={busy || disabled}
            aria-label={t('aiArtifact.export.title')}
            title={t('aiArtifact.export.title')}
          >
            <Download />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56">
          {FILES.map(
            ([extension, Icon, label]) =>
              files[extension] && (
                <DropdownMenuItem key={extension} disabled={waits} onSelect={() => void save(files[extension], extension)}>
                  <Icon />
                  {t(label)}
                </DropdownMenuItem>
              ),
          )}
          {pdf && (
            <DropdownMenuItem disabled={waits} onSelect={pdf}>
              <Printer />
              {t('aiArtifact.export.pdf')}
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}
