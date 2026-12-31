import React, { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { isImage } from '../files/attachedImage';
import type { ShownImages } from '../shownImages';
import { namedImages } from '../slides/deck';
import type { Blocked } from '../slides/edit';
import FormatBar from '../slides/FormatBar';
import SlideFrame from '../slides/SlideFrame';
import StageOverlay from '../slides/StageOverlay';
import { Stage, useStage } from '../slides/useStage';
import { putFaces } from './boardPage';
import type { Board } from './boards';

type Props = {
  board: Board;
  active: boolean;
  images: ShownImages;
  /** Those that came since the last drawing too. */
  known: React.MutableRefObject<ShownImages>;
  stages: React.MutableRefObject<Map<string, Stage>>;
  /** Where the tools of the active board are drawn. */
  tools: HTMLElement | null;
  busy: boolean;
  onActive: () => void;
  onChange: (html: string, tag?: string) => void;
  onImages: (images: ShownImages) => void;
  onPickImage: () => void;
  onDropImages: (files: File[]) => void;
  onBlocked: (why: Blocked) => void;
  onDrawn: (page: Document) => Promise<void>;
  /** The other board that lies the most under a place of the window. */
  boardUnder: (place: DOMRect) => Stage | null;
};

/** One board that is changed by hand, on the board itself. */
export default function BoardStage({
  board,
  active,
  images,
  known,
  stages,
  tools,
  busy,
  onActive,
  onChange,
  onImages,
  onPickImage,
  onDropImages,
  onBlocked,
  onDrawn,
  boardUnder,
}: Props) {
  const { t } = useTranslation();
  const { id, name, width, height } = board;
  const standing = useRef<string | null>(null);
  const stage = useStage({
    skipped: false,
    images,
    onImages,
    onBlocked,
    boardUnder,
    onChange: (text, tag) => {
      const html = namedImages(text, known.current);
      if (html === standing.current) return;
      standing.current = html;
      onChange(html, tag);
    },
    onFont: (page, named) => {
      // Meanwhile the words stand in another font, and the check afterwards tells when it stays so.
      const measured = () => stages.current.get(id)?.refresh();
      void putFaces(page, named)
        .catch(() => undefined)
        .then(() => onDrawn(page))
        .then(measured);
    },
  });
  stages.current.set(id, stage);
  useEffect(() => () => void stages.current.delete(id), []);
  return (
    <div
      onFocus={onActive}
      onDragOver={event => event.dataTransfer.types.includes('Files') && event.preventDefault()}
      onDrop={event => {
        const files = Array.from(event.dataTransfer.files);
        if (!files.length) return;
        event.preventDefault();
        onActive();
        onDropImages(files.filter(isImage));
      }}
    >
      <SlideFrame
        board={{ width, height }}
        open={!!stage.typing}
        style=""
        slide={board.html}
        images={images}
        standing={standing}
        onDrawn={page => {
          stage.onDrawn(page);
          void onDrawn(page).then(() => stages.current.get(id)?.refresh());
        }}
        title={t('aiArtifact.design.view.board', { name })}
        className={active ? 'ring-1 ring-primary' : 'ring-1 ring-border'}
      >
        {scale => <StageOverlay stage={stage} scale={scale} />}
      </SlideFrame>
      {active && tools && createPortal(<FormatBar stage={stage} busy={busy} onImage={onPickImage} />, tools)}
    </div>
  );
}
