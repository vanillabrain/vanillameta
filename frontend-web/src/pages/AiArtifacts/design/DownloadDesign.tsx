import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { zipSync } from 'fflate';
import { Download } from 'lucide-react';
import type { AiArtifactDetail } from '@/api/aiArtifactService';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { exportFileName, saveFile } from '../exportFile';
import { pageOf, PdfPage, pdfFile } from './boardPdf';
import { boardPng, FontMissing, isWebKit, pngProblem, TooLarge } from './boardPng';
import { Board, readDesign } from './boards';
import { cutOff, Side } from './cutOff';
import { openBoard } from './hiddenBoard';

type Props = {
  artifact: Pick<AiArtifactDetail, 'title' | 'content'> & Partial<Pick<AiArtifactDetail, 'images'>>;
  /** The board that is looked at. */
  board: string | null;
  disabled?: boolean;
};
/** What a person should know about a board before taking it. */
type Check = { cut: Side[]; blocked: boolean };

const PDF_SCALE = 2;
const PAGE_PIXELS = 64_000_000;
const PDF_PIXELS = 400_000_000;
const NAME_LENGTH = 100;

const pdfScale = ({ width, height }: Board) => Math.min(PDF_SCALE, Math.sqrt(PAGE_PIXELS / (width * height)));

/** Marks that nobody sees and that show a name in another order than it is written. */
const ORDER_MARKS = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
const fileName = (name: string, extension: string) => exportFileName(name.replace(ORDER_MARKS, ''), extension);

/** A name for each board that no other has, on a disk that does not tell A from a. */
function fileNames(title: string, boards: Board[], extension: string, mark = '') {
  const used = new Set<string>();
  return boards.map(({ name }) => {
    let file: string;
    for (let count = 1; !file || used.has(file.toLowerCase()); count += 1) {
      const end = ` - ${name}${count > 1 ? ` (${count})` : ''}${mark}`;
      file = fileName(title.slice(0, NAME_LENGTH - end.length) + end, extension);
    }
    used.add(file.toLowerCase());
    return file;
  });
}

/** The download button of a design. The files are made in the browser, so reading the artifact is right enough. */
export default function DownloadDesign({ artifact, board: lookedAt, disabled }: Props) {
  const { t } = useTranslation();
  const { title, content, images } = artifact;
  const html = String(content.html);
  const [open, setOpen] = useState(false);
  const boards = useMemo(() => (open ? readDesign(html).boards : []), [open, html]);
  const [left, setLeft] = useState<string[]>([]);
  const [scale, setScale] = useState('2');
  const [checks, setChecks] = useState<Record<string, Check>>({});
  const [progress, setProgress] = useState<string | null>(null);
  const [told, setTold] = useState<{ text: string; failed?: boolean } | null>(null);
  /** The work that still counts: closing the dialog ends it. */
  const work = useRef({});
  const making = useRef(false);

  useEffect(() => {
    const own = {};
    work.current = own;
    setChecks({});
    setLeft([]);
    // A newer version ends the work too, with the dialog still open.
    setTold(making.current && boards.length ? { text: say('changed'), failed: true } : null);
    making.current = false;
    setProgress(null);
    const checkAll = async () => {
      for (const board of boards) {
        let check: Check = { cut: [], blocked: false };
        try {
          // eslint-disable-next-line no-await-in-loop
          const { page, failed, close } = await openBoard(board, images);
          try {
            // In another font the lines end somewhere else.
            check = {
              cut: failed.length ? [] : cutOff(page),
              blocked: !!pngProblem(page),
            };
          } finally {
            close();
          }
        } catch {
          // Making the file fails too, and says so.
        }
        if (work.current !== own) return;
        setChecks(before => ({ ...before, [board.id]: check }));
      }
    };
    void checkAll();
    return () => {
      work.current = {};
    };
  }, [boards, images]);

  const isChecked = boards.every(({ id }) => checks[id]);
  const chosen = boards.filter(({ id }) => !left.includes(id) && !checks[id]?.blocked);
  const say = (key: string, values?: Record<string, unknown>) => t(`aiArtifact.design.download.${key}`, values);

  const make = async (kind: 'png' | 'pdf') => {
    const own = {};
    work.current = own;
    setTold(null);
    const pngScale = Number(scale);
    const pixels = chosen.reduce((sum, board) => sum + board.width * board.height * pdfScale(board) ** 2, 0);
    if (kind === 'pdf' && pixels > PDF_PIXELS) {
      setTold({ text: say('tooMany'), failed: true });
      return;
    }
    making.current = true;
    try {
      const pngs: Uint8Array[] = [];
      const pages: PdfPage[] = [];
      for (const board of chosen) {
        setProgress(say('making', { at: pngs.length + pages.length + 1, count: chosen.length }));
        /* eslint-disable no-await-in-loop */
        const { page, close } = await openBoard(board, images);
        let png: Blob;
        try {
          png = await boardPng(page, kind === 'pdf' ? pdfScale(board) : pngScale);
        } finally {
          close();
        }
        if (kind === 'pdf') pages.push(await pageOf(png, board));
        else pngs.push(new Uint8Array(await png.arrayBuffer()));
        /* eslint-enable no-await-in-loop */
        if (work.current !== own) return;
      }
      if (kind === 'pdf') {
        const name = chosen.length > 1 ? fileName(title, 'pdf') : fileNames(title, chosen, 'pdf')[0];
        saveFile(pdfFile(pages, title), name);
        if (chosen.some(board => pdfScale(board) < PDF_SCALE)) setTold({ text: say('reduced') });
      } else {
        const names = fileNames(title, chosen, 'png', pngScale > 1 ? `@${pngScale}x` : '');
        if (pngs.length === 1) saveFile(new Blob([pngs[0] as BlobPart], { type: 'image/png' }), names[0]);
        else {
          // A PNG is packed already.
          const zip = zipSync(Object.fromEntries(names.map((name, index) => [name, pngs[index]])), { level: 0 });
          saveFile(new Blob([zip as BlobPart], { type: 'application/zip' }), fileName(title, 'zip'));
        }
      }
    } catch (error) {
      if (work.current !== own) return;
      let text = t('aiArtifact.export.failed');
      if (error instanceof FontMissing) text = say('fontMissing');
      if (error instanceof TooLarge) text = say(kind === 'png' && pngScale > 1 ? 'tooLarge' : 'tooLargeAnyway');
      setTold({ text, failed: true });
    }
    making.current = false;
    setProgress(null);
  };

  const isIdle = isChecked && !progress;
  const others = boards.filter(({ id }) => id !== lookedAt).map(({ id }) => id);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Button
        variant="ghost"
        size="icon"
        disabled={disabled}
        aria-label={say('title')}
        title={say('title')}
        onClick={() => setOpen(true)}
      >
        <Download />
      </Button>
      <DialogContent showCloseButton={false} className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{say('title')}</DialogTitle>
          <DialogDescription>{say('which')}</DialogDescription>
        </DialogHeader>
        <ul className="flex max-h-[45dvh] flex-col gap-3 overflow-y-auto p-1">
          {boards.map(({ id, name, width, height }) => {
            const { cut = [], blocked = false } = checks[id] ?? {};
            return (
              <li key={id}>
                <label className="flex items-center gap-2">
                  <Checkbox
                    checked={!left.includes(id) && !blocked}
                    disabled={blocked || !!progress}
                    onCheckedChange={checked =>
                      setLeft(before => (checked === true ? before.filter(other => other !== id) : [...before, id]))
                    }
                  />
                  <span className="min-w-0 truncate font-medium">{name}</span>
                  <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                    {width} × {height}
                  </span>
                </label>
                {cut.length > 0 && (
                  <p className="mt-1 pl-6 break-words text-destructive">
                    {say('cutOff', { name, sides: cut.map(side => say(side)).join(', ') })}
                  </p>
                )}
                {blocked && <p className="mt-1 pl-6 text-destructive">{say('fields')}</p>}
              </li>
            );
          })}
        </ul>
        {others.length > 0 && (
          <Button
            variant="link"
            size="sm"
            className="h-auto justify-self-start px-0 py-1"
            disabled={!!progress}
            onClick={() => setLeft(left.length ? [] : others)}
          >
            {say(left.length ? 'all' : 'onlyThis')}
          </Button>
        )}
        <RadioGroup
          value={scale}
          onValueChange={setScale}
          disabled={!!progress}
          aria-label={say('scale')}
          className="flex items-center gap-4"
        >
          <span aria-hidden className="text-muted-foreground">
            {say('scale')}
          </span>
          {['2', '1'].map(value => (
            <label key={value} className="flex items-center gap-2">
              <RadioGroupItem value={value} />
              {say('times', { scale: value })}
            </label>
          ))}
        </RadioGroup>
        {scale === '2' && isWebKit() && <p className="text-xs break-keep text-muted-foreground">{say('thinBorders')}</p>}
        <p className="text-xs break-keep text-muted-foreground">
          {chosen.length > 1 && `${say('zip')} `}
          {say('pdfWords')}
        </p>
        <p role="status" className="text-muted-foreground empty:hidden">
          {progress ?? (open && !isChecked ? say('checking') : told && !told.failed ? told.text : null)}
        </p>
        {told?.failed && (
          <p role="alert" className="text-destructive">
            {told.text}
          </p>
        )}
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="outline">{say('close')}</Button>
          </DialogClose>
          <Button variant="outline" disabled={!isIdle || !chosen.length} onClick={() => void make('pdf')}>
            {say('pdf')}
          </Button>
          <Button disabled={!isIdle || !chosen.length} onClick={() => void make('png')}>
            {say('png')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
