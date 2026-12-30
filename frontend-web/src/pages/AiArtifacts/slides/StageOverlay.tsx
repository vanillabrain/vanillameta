import React from 'react';
import { useTranslation } from 'react-i18next';
import { boxOf } from './edit';
import type { Handle, Stage } from './useStage';

const HANDLES: Handle[] = [-1, 0, 1].flatMap(y => [-1, 0, 1].filter(x => x || y).map(x => ({ x, y } as Handle)));
const cursorOf = ({ x, y }: Handle) => (!y ? 'ew-resize' : !x ? 'ns-resize' : x === y ? 'nwse-resize' : 'nesw-resize');

/**
 * Lies over the frame and takes every press. The frame would keep them to itself, and Safari tells nobody of what
 * happens in a frame that runs no scripts. Where someone types there is a hole, so the caret and the keyboard are the
 * browser's own.
 */
export default function StageOverlay({ stage, scale }: { stage: Stage; scale: number }) {
  const { t } = useTranslation();
  const { selected, typing, guides, overlay } = stage;
  const placed = (item: Element) => {
    const { x, y, width, height } = boxOf(item);
    return { left: x * scale, top: y * scale, width: width * scale, height: height * scale };
  };
  const hole = typing && placed(typing);
  const edge = 4;
  return (
    <>
      <div
        ref={overlay}
        role="group"
        tabIndex={0}
        aria-label={t('aiArtifact.slides.stage')}
        aria-describedby="slide-stage-hint"
        className="absolute inset-0 touch-none outline-none focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset"
        style={
          hole && {
            clipPath: `path(evenodd, "M0 0H9999V9999H0Z M${hole.left - edge} ${hole.top - edge}h${hole.width + 2 * edge}v${
              hole.height + 2 * edge
            }h${-hole.width - 2 * edge}Z")`,
          }
        }
        onPointerDown={event => {
          overlay.current?.focus({ preventScroll: true });
          stage.begin(event);
        }}
        onPointerMove={stage.move}
        onPointerUp={stage.end}
        onPointerCancel={stage.end}
        onDoubleClick={stage.onDoubleClick}
        onKeyDown={stage.onKeyDown}
        onCopy={event => stage.onCopy(event, false)}
        onCut={event => stage.onCopy(event, true)}
      />
      <span id="slide-stage-hint" className="sr-only">
        {t('aiArtifact.slides.stageHint')}
      </span>
      {guides.map(({ x, y }, index) => (
        <div
          key={index}
          className="pointer-events-none absolute bg-pink-500"
          style={
            x === undefined
              ? { left: 0, right: 0, top: y * scale, height: 1 }
              : { top: 0, bottom: 0, left: x * scale, width: 1 }
          }
        />
      ))}
      {selected
        .filter(item => item.isConnected)
        .map((item, index) => (
          <div
            key={index}
            data-selected
            className="pointer-events-none absolute outline-2 outline-primary"
            style={placed(item)}
          >
            {selected.length === 1 &&
              !typing &&
              HANDLES.map(handle => (
                <span
                  key={`${handle.x}${handle.y}`}
                  data-handle={`${handle.x},${handle.y}`}
                  className="pointer-events-auto absolute size-2.5 -translate-x-1/2 -translate-y-1/2 touch-none rounded-xs border border-primary bg-white"
                  style={{
                    left: `${(handle.x + 1) * 50}%`,
                    top: `${(handle.y + 1) * 50}%`,
                    cursor: cursorOf(handle),
                  }}
                  onPointerDown={event => stage.begin(event, handle)}
                  onPointerMove={stage.move}
                  onPointerUp={stage.end}
                  onPointerCancel={stage.end}
                />
              ))}
          </div>
        ))}
    </>
  );
}
