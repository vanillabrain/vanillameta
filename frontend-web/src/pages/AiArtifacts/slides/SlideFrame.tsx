import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { cn } from '@/lib/utils';
import { boardPage, putFaces } from '../design/boardPage';
import type { BoardSize } from '../design/boards';
import { ShownImages, withImages } from '../shownImages';
import { readSlide, SLIDE } from './deck';
import { slidePage } from './slidePage';

type Props = {
  /** The rules of the deck. */
  style: string;
  slide: string;
  images?: ShownImages;
  title: string;
  /** Lets the pointer into the slide, to mark words. */
  open?: boolean;
  className?: string;
  /** The page of the frame, each time a slide was put into it. */
  onDrawn?: (page: Document) => void;
  /** The slide as it already stands in the frame, so that what was changed there is not drawn over. */
  standing?: React.MutableRefObject<string | null>;
  /** A board of a design instead of a slide. `reader`: its fields are only looked at. */
  board?: BoardSize & { reader?: boolean };
  /** Over the slide, told how many screen px one px of the slide takes. */
  children?: (scale: number) => React.ReactNode;
};

/** One slide, as wide as its place. */
export default function SlideFrame({
  style,
  slide,
  images,
  title,
  open,
  className,
  onDrawn,
  standing,
  board,
  children,
}: Props) {
  const { width, height } = board ?? SLIDE;
  const reader = board?.reader;
  const place = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const own = useRef<string | null>(null);
  const shown = standing ?? own;
  const [scale, setScale] = useState(0);
  const [page, setPage] = useState<Document | null>(null);
  const [round, setRound] = useState(0);
  const source = useMemo(
    () => (board ? boardPage({ width, height }, { reader }) : slidePage(style)),
    [style, !board, width, height, reader],
  );
  const tell = useRef(onDrawn);
  tell.current = onDrawn;

  useLayoutEffect(() => {
    const measure = () => setScale((place.current?.clientWidth ?? 0) / width);
    measure();
    // The one of the window that it stands in, which may be the second one.
    const view = place.current?.ownerDocument.defaultView as typeof globalThis | null | undefined;
    // A window that was closed a moment ago has none.
    if (!view) return undefined;
    const watcher = new view.ResizeObserver(measure);
    watcher.observe(place.current);
    return () => watcher.disconnect();
  }, [width]);

  useEffect(() => {
    if (!page?.body || shown.current === slide) return;
    shown.current = slide;
    const section = readSlide(slide);
    // A skipped slide is still looked at and changed; only presenting leaves it out.
    section.removeAttribute('hidden');
    page.body.innerHTML = withImages(section.outerHTML, images);
    // Without them the words stand in another font, which `boardDrawn` tells of.
    if (board) void putFaces(page, slide).catch(() => undefined);
    tell.current?.(page);
  }, [page, slide, images]);

  return (
    <div
      ref={place}
      // The frame cuts off what is on a board. What stands over it, such as a handle at its edge, is not cut off.
      className={cn('relative w-full bg-white', !board && 'aspect-video overflow-hidden', className)}
      style={board && { aspectRatio: `${width} / ${height}` }}
    >
      <iframe
        key={round}
        ref={frame}
        title={title}
        // Never add allow-scripts: with allow-same-origin a deck could then act as the person who looks at it.
        sandbox="allow-same-origin"
        referrerPolicy="no-referrer"
        srcDoc={source}
        tabIndex={-1}
        onLoad={() => {
          const loaded = frame.current?.contentDocument ?? null;
          shown.current = null;
          // Anything else than the page above has none of its rules: start again.
          if (!loaded?.URL.startsWith('about:')) {
            setPage(null);
            setRound(value => value + 1);
          } else setPage(loaded);
        }}
        className={cn('absolute top-0 left-0 origin-top-left border-0', !open && 'pointer-events-none')}
        style={{ width, height, transform: `scale(${scale})` }}
      />
      {scale > 0 && children?.(scale)}
    </div>
  );
}
