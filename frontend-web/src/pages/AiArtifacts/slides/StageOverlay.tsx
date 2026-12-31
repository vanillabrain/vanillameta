import React, { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils';
import { pointOf, shapeOf, through } from '../design/shape';
import { boxOf } from './edit';
import type { Handle, Stage } from './useStage';

const HANDLES: Handle[] = [-1, 0, 1].flatMap(y => [-1, 0, 1].filter(x => x || y).map(x => ({ x, y } as Handle)));
const cursorOf = ({ x, y }: Handle) => (!y ? 'ew-resize' : !x ? 'ns-resize' : x === y ? 'nwse-resize' : 'nesw-resize');

/** Screen px that stay free between two handles across from each other. */
const ROOM = 34;

/** On a board, which may have any colour and hold turned things: a line of two colours along the sides themselves. */
function Outline({ item, scale, thin }: { item: Element; scale: number; thin?: boolean }) {
  const shape = shapeOf(item);
  const corners = [
    { x: -1, y: -1 },
    { x: 1, y: -1 },
    { x: 1, y: 1 },
    { x: -1, y: 1 },
  ]
    .map(side => pointOf(shape, side))
    .map(({ x, y }) => `${x * scale},${y * scale}`)
    .join(' ');
  return (
    <svg aria-hidden className="pointer-events-none absolute inset-0 size-full overflow-visible fill-none">
      <polygon points={corners} className="stroke-white" strokeWidth={thin ? 3 : 5} />
      <polygon
        points={corners}
        data-selected={thin ? undefined : true}
        className="stroke-indigo-600"
        strokeWidth={thin ? 1.5 : 2}
        strokeDasharray={thin ? '5 3' : undefined}
      />
    </svg>
  );
}

/** Where a handle stands, in screen px. Beside something small it stands off, so that this can still be pressed. */
function placeOfHandle(item: Element, handle: Handle, scale: number) {
  const shape = shapeOf(item);
  const at = pointOf(shape, handle);
  const off = (side: { x: number; y: number }, size: number) => {
    const along = through(shape.linear, side);
    const length = Math.hypot(along.x, along.y) || 1;
    const by = Math.max(0, (ROOM - size * length * scale) / 2) / length;
    return { x: along.x * by, y: along.y * by };
  };
  const wide = off({ x: handle.x, y: 0 }, shape.width);
  const high = off({ x: 0, y: handle.y }, shape.height);
  const { a, b } = { a: shape.linear[0], b: shape.linear[1] };
  return {
    left: at.x * scale + (handle.x ? wide.x : 0) + (handle.y ? high.x : 0),
    top: at.y * scale + (handle.x ? wide.y : 0) + (handle.y ? high.y : 0),
    rotate: `${Math.atan2(b, a)}rad`,
  };
}

/**
 * Lies over the frame and takes every press. The frame would keep them to itself, and Safari tells nobody of what
 * happens in a frame that runs no scripts. Where someone types there is a hole, so the caret and the keyboard are the
 * browser's own.
 */
export default function StageOverlay({ stage, scale }: { stage: Stage; scale: number }) {
  const { t } = useTranslation();
  const { selected, typing, guides, overlay, board, cell } = stage;
  const hint = useId();
  const placed = (item: Element) => {
    const { x, y, width, height } = boxOf(item);
    return { left: x * scale, top: y * scale, width: width * scale, height: height * scale };
  };
  const hole = typing && placed(typing);
  const edge = 4;
  const far = board ? 99999 : 9999;
  const words = board ? 'design.edit' : 'slides';
  return (
    <>
      <div
        ref={overlay}
        role="group"
        tabIndex={0}
        aria-label={t(`aiArtifact.${words}.stage`)}
        aria-describedby={hint}
        className={cn(
          'absolute inset-0 touch-none outline-none focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset',
          // Round a whole board the ring would look like a selection.
          board && selected.length > 0 && 'focus-visible:ring-0',
        )}
        style={
          hole && {
            clipPath: `path(evenodd, "M0 0H${far}V${far}H0Z M${hole.left - edge} ${hole.top - edge}h${
              hole.width + 2 * edge
            }v${hole.height + 2 * edge}h${-hole.width - 2 * edge}Z")`,
          }
        }
        onPointerDown={event => {
          // The keyboard of a finger that only pans must not go to another board.
          if (!board || event.pointerType !== 'touch') stage.focus();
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
      <span id={hint} className="sr-only">
        {t(`aiArtifact.${words}.stageHint`)}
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
      {board && (
        <>
          {selected
            .filter(item => item.isConnected && item !== typing)
            .map((item, index) => (
              <Outline key={index} item={item} scale={scale} />
            ))}
          {(typing || cell)?.isConnected && <Outline item={typing || cell} scale={scale} thin />}
          {selected.length === 1 &&
            selected[0].isConnected &&
            !typing &&
            HANDLES.map(handle => (
              <span
                key={`${handle.x}${handle.y}`}
                data-handle={`${handle.x},${handle.y}`}
                className="absolute size-2.5 -translate-x-1/2 -translate-y-1/2 touch-none rounded-xs border border-indigo-600 bg-white shadow-sm before:absolute before:-inset-0.5 pointer-coarse:before:-inset-[7px]"
                style={{ ...placeOfHandle(selected[0], handle, scale), cursor: cursorOf(handle) }}
                onPointerDown={event => stage.begin(event, handle)}
                onPointerMove={stage.move}
                onPointerUp={stage.end}
                onPointerCancel={stage.end}
                onDoubleClick={stage.onDoubleClick}
              />
            ))}
        </>
      )}
      {!board &&
        selected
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
