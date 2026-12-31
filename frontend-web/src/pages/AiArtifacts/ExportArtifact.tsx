import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Download, FileSpreadsheet, FileText, Presentation, Printer } from 'lucide-react';
import { AiArtifactDetail } from '@/api/aiArtifactService';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { EXCEL_MIME, excelFile, excelTable } from './artifactExcel';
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

/** Made in the browser from what is already on the screen, so it needs no right beyond reading the artifact. */
export default function ExportArtifact({
  artifact,
  disabled,
  seen,
}: {
  artifact: Pick<AiArtifactDetail, 'kind' | 'title' | 'content'> & Partial<Pick<AiArtifactDetail, 'images'>>;
  /** While something else is on the screen: printing prints what is seen. */
  disabled?: boolean;
  /** A sheet as this person looks at it, once its values are there. */
  seen?: { sheet: () => SeenSheet } | null;
}) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const { kind, title, content, images = {} } = artifact;
  // A web page runs in a frame that may not open the print window.
  if (kind === 'html') return null;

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
  const excel = () => {
    if (kind === 'sheet') {
      const sheet = seen?.sheet();
      if (!sheet) throw new Error('No values yet');
      return blobOf(excelFile(title, sheet, sheet.values, sheet.live), EXCEL_MIME);
    }
    const table = excelTable(artifact, t('aiArtifact.category'));
    if (!table) throw new Error('No table');
    return blobOf(excelFile(title, table), EXCEL_MIME);
  };
  const word = async () => blobOf(wordFile(await treeOf(String(content.markdown)), { title, images }), DOCX_MIME);
  const pptx = async () => {
    if (kind === 'slides') return blobOf(pptxFile(await drawnDeck(readDeck(String(content.html)), images)), PPTX_MIME);
    const tree = kind === 'document' ? await treeOf(String(content.markdown)) : undefined;
    return blobOf(pptxFile(artifactSlides(artifact, { tree, category: t('aiArtifact.category') })), PPTX_MIME);
  };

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
          {kind !== 'document' && kind !== 'slides' && (
            <DropdownMenuItem disabled={disabled || (kind === 'sheet' && !seen)} onSelect={() => void save(excel, 'xlsx')}>
              <FileSpreadsheet />
              {t('aiArtifact.export.excel')}
            </DropdownMenuItem>
          )}
          {kind === 'document' && (
            <DropdownMenuItem disabled={disabled} onSelect={() => void save(word, 'docx')}>
              <FileText />
              {t('aiArtifact.export.word')}
            </DropdownMenuItem>
          )}
          {kind !== 'sheet' && (
            <DropdownMenuItem disabled={disabled} onSelect={() => void save(pptx, 'pptx')}>
              <Presentation />
              {t('aiArtifact.export.pptx')}
            </DropdownMenuItem>
          )}
          {/* After the menu has closed: the print window stops the page. */}
          <DropdownMenuItem
            disabled={disabled || (kind === 'sheet' && !seen)}
            onSelect={() =>
              kind === 'slides'
                ? void run(() => printDeck(readDeck(String(content.html)), images, title))
                : void setTimeout(() => window.print(), 200)
            }
          >
            <Printer />
            {t('aiArtifact.export.pdf')}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}
