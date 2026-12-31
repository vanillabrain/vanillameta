import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { partIn, SelectedPart } from '../selectedPart';
import type { ShownImages } from '../shownImages';
import SlideFrame from '../slides/SlideFrame';
import { readDesign } from './boards';
import DesignCanvas, { CanvasHandle } from './DesignCanvas';
import { useMissingFonts } from './useMissingFonts';

const SETTLED_MS = 200;
const FIELDS = 'input, select, textarea, button';

type ViewProps = {
  html: string;
  images?: ShownImages;
  /** The board that is looked at. Without it the view keeps its own. */
  board?: string | null;
  onBoard?: (id: string) => void;
  onSelect?: (part: SelectedPart | null) => void;
  /** Shows the newest board, while an answer is written. */
  follow?: boolean;
};

/** A design to look at: its boards side by side. */
export default function DesignView({ html, images, board, onBoard, onSelect, follow }: ViewProps) {
  const { t } = useTranslation();
  const { boards } = useMemo(() => readDesign(html), [html]);
  const [own, setOwn] = useState<string | null>(null);
  const fonts = useMissingFonts(boards.map(({ id }) => id));
  const canvas = useRef<CanvasHandle>(null);
  const watched = useRef(new WeakSet<Document>());
  const settle = useRef<ReturnType<typeof setTimeout>>();
  const select = useRef(onSelect);
  select.current = onSelect;
  useEffect(() => () => clearTimeout(settle.current), []);
  const last = boards[boards.length - 1];
  const wanted = board === undefined ? own : board;
  const active = follow ? last : boards.find(({ id }) => id === wanted) ?? boards[0];
  useEffect(() => {
    if (follow && active) canvas.current?.show(active.id);
  }, [follow, active?.id]);
  if (!active) throw new Error('No board');

  const onActive = (id: string) => {
    if (id === active.id) return;
    setOwn(id);
    onBoard?.(id);
    select.current?.(null);
  };
  const onDrawn = (id: string, page: Document) => {
    // Nothing on a board can be filled in, and no rule of the board changes that.
    page.querySelectorAll(FIELDS).forEach(field => field.toggleAttribute('inert', true));
    void fonts.check(id, page);
    if (watched.current.has(page)) return;
    watched.current.add(page);
    // A label would pass the press on to its field.
    page.addEventListener('click', event => event.preventDefault());
    page.addEventListener('selectionchange', () => {
      clearTimeout(settle.current);
      settle.current = setTimeout(() => select.current?.(partIn(page.body, page.getSelection())), SETTLED_MS);
    });
  };

  return (
    <div className="flex min-w-0 flex-col gap-3">
      {fonts.notice}
      <DesignCanvas
        ref={canvas}
        boards={boards}
        active={active.id}
        onActive={onActive}
        label={t('aiArtifact.new.design')}
        draw={({ id, name, width, height, html: slide }) => (
          <SlideFrame
            board={{ width, height, reader: true }}
            style=""
            slide={slide}
            images={images}
            title={t('aiArtifact.design.view.board', { name })}
            open={!!onSelect && id === active.id}
            onDrawn={page => onDrawn(id, page)}
            className={id === active.id && boards.length > 1 ? 'ring-2 ring-primary' : 'ring-1 ring-border'}
          />
        )}
      />
    </div>
  );
}
