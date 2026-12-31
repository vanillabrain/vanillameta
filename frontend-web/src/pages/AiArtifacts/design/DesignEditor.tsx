import React, { useEffect, useRef, useState } from 'react';
import { Plus, Redo2, Undo2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { AiArtifactDetail } from '@/api/aiArtifactService';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import ArtifactToolbar from '../ArtifactToolbar';
import { DESIGN, Saved, useAutosave } from '../autosave';
import { AttachedImage, IMAGE_TYPES, pastedImages } from '../files/attachedImage';
import { MAX_FILE_MB, readAttachedFile } from '../files/attachedFile';
import { keptDraft } from '../keptDrafts';
import SaveProblem from '../SaveProblem';
import type { ShownImages } from '../shownImages';
import { Blocked, hexOf } from '../slides/edit';
import { ACROSS, Stage } from '../slides/useStage';
import BoardHead from './BoardHead';
import { Board, copyOf, designText, freeBoardId, readDesign, withBoard } from './boards';
import BoardStage from './BoardStage';
import DesignCanvas, { CanvasHandle } from './DesignCanvas';
import { DESIGN_LIMITS } from './rules';
import { useMissingFonts } from './useMissingFonts';

type Props = {
  artifact: AiArtifactDetail;
  keepAs: string;
  /** What the bar offers besides editing. */
  actions: React.ReactNode;
  /** The board that is looked at. */
  board: string | null;
  onBoard: (id: string) => void;
  /** Reads the artifact again. */
  onReload: () => Promise<unknown>;
  onSaved?: (saved: Saved) => void;
  onClose: () => void;
};
/** `at`: the board that the step changed, which undoing it leads to. */
type Step = { boards: Board[]; at: string };

const STEPS = 200;
/** A field of the page has its own undo and paste. */
const ownsKeys = (target: EventTarget) => (target as Element).matches('input:not([type=color]), textarea, select');
const isSame = (some: Board[], others: Board[]) =>
  some.length === others.length && some.every(({ html }, index) => html === others[index].html);

const sizeOf = async (url: string) => {
  const picture = new Image();
  picture.src = url;
  await picture.decode();
  return { width: picture.naturalWidth, height: picture.naturalHeight };
};

/** The boards of a design changed by hand, side by side, and saved as one goes. */
export default function DesignEditor({
  artifact,
  keepAs,
  actions,
  board: lookedAt,
  onBoard,
  onReload,
  onSaved,
  onClose,
}: Props) {
  const { t } = useTranslation();
  const say = (key: string, facts?: Record<string, unknown>) => t(`aiArtifact.design.edit.${key}`, facts);
  const [earlier] = useState(() => {
    const draft = keptDraft(keepAs);
    return draft?.draft.kind === 'design' ? { ...draft, html: draft.draft.text } : undefined;
  });
  const [boards, setBoards] = useState(
    () => readDesign(earlier?.html ?? String(artifact.content.html), { unsaved: !!earlier }).boards,
  );
  const [title, setTitle] = useState(earlier?.title ?? artifact.title);
  const [wanted, setWanted] = useState(lookedAt);
  const active = boards.find(({ id }) => id === wanted) ?? boards[0];
  if (!active) throw new Error('No board');
  // One press may end the typing on one board and then do its own work on another, before anything is drawn again.
  const latest = useRef(boards);
  const activeNow = useRef(active.id);
  const past = useRef<Step[]>([]);
  const future = useRef<Step[]>([]);
  const lastTag = useRef<string>();
  const stages = useRef(new Map<string, Stage>());
  const canvas = useRef<CanvasHandle>(null);
  const [tools, setTools] = useState<HTMLElement | null>(null);
  const [images, setImages] = useState<ShownImages>(() => ({
    ...artifact.images,
    ...Object.fromEntries((earlier?.images ?? []).map(({ id, url }) => [id, url])),
  }));
  const known = useRef(images);
  const justAdded = useRef<AttachedImage[]>([]);
  const [adding, setAdding] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const [blocked, setBlocked] = useState<Blocked | null>(null);
  const [leaving, setLeaving] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const fonts = useMissingFonts(boards.map(({ id }) => id));
  const save = useAutosave({
    form: DESIGN,
    artifact,
    keepAs,
    onSaved,
    kept: earlier && {
      written: { title: earlier.title, text: earlier.html },
      base: earlier.base ?? artifact.revision,
      images: earlier.images ?? [],
    },
  });

  const write = (name = title) => {
    save.write({ title: name, text: designText(latest.current) }, justAdded.current);
    justAdded.current = [];
  };
  const goTo = (id: string) => {
    if (id === activeNow.current) return;
    stages.current.get(activeNow.current)?.leave();
    lastTag.current = undefined;
    activeNow.current = id;
    setWanted(id);
    onBoard(id);
  };
  const put = (next: Board[]) => {
    latest.current = next;
    setBoards(next);
    write();
  };
  const change = (next: Board[], at: string, tag?: string) => {
    if (isSame(next, latest.current)) return;
    const own = tag && (tag.startsWith(ACROSS) ? tag : `${at}:${tag}`);
    if (!own || own !== lastTag.current) past.current = [...past.current, { boards: latest.current, at }].slice(-STEPS);
    lastTag.current = own;
    future.current = [];
    put(next);
  };
  const [reveal, setReveal] = useState<string | null>(null);
  useEffect(() => {
    if (reveal) canvas.current?.show(reveal);
    setReveal(null);
  }, [reveal]);
  const undo = (redo: boolean) => {
    // The typing ends first: its last letters are a part of the step.
    stages.current.get(activeNow.current)?.stopTyping();
    const [from, to] = redo ? [future, past] : [past, future];
    const step = from.current[from.current.length - 1];
    if (!step) return;
    from.current = from.current.slice(0, -1);
    to.current = [...to.current, { boards: latest.current, at: step.at }];
    const index = latest.current.findIndex(({ id }) => id === step.at);
    // The board that was added is gone again: the one beside it is looked at.
    const at = step.boards.some(({ id }) => id === step.at)
      ? step.at
      : step.boards[Math.min(Math.max(index - 1, 0), step.boards.length - 1)].id;
    goTo(at);
    lastTag.current = undefined;
    put(step.boards);
    setReveal(at);
  };
  const undoKey = (event: KeyboardEvent | React.KeyboardEvent) => {
    const key = event.key.toLowerCase();
    if (!(event.metaKey || event.ctrlKey) || !['z', 'y'].includes(key) || ownsKeys(event.target)) return;
    event.preventDefault();
    undo(event.shiftKey || key === 'y');
  };
  const onUndoKey = useRef(undoKey);
  onUndoKey.current = undoKey;
  useEffect(() => {
    // After something was removed, nothing on the page has the keyboard.
    const listen = (event: KeyboardEvent) => event.target === document.body && onUndoKey.current(event);
    document.addEventListener('keydown', listen);
    return () => document.removeEventListener('keydown', listen);
  }, []);

  const stopTyping = () => stages.current.get(activeNow.current)?.stopTyping();
  /** Puts boards in, takes them out or orders them. `make` may change the list it is given, and says what to look at. */
  const arrange = (at: string, make: (list: Board[], index: number) => string) => {
    stopTyping();
    const next = [...latest.current];
    const to = make(
      next,
      next.findIndex(({ id }) => id === at),
    );
    change(next, next.some(({ id }) => id === at) ? to : at);
    goTo(to);
    setReveal(to);
  };
  const add = () =>
    arrange(activeNow.current, (list, index) => {
      const { width, height } = list[index];
      let number = list.length + 1;
      while (list.some(({ name }) => name === say('newName', { number }))) number += 1;
      const name = say('newName', { number });
      const id = freeBoardId(list);
      const html = `<section id="${id}"></section>`;
      list.splice(index + 1, 0, withBoard({ id, name, width, height, html }, { background: '#ffffff' }));
      return id;
    });
  const copy = (at: string) =>
    arrange(at, (list, index) => {
      const id = freeBoardId(list);
      const nameOf = (number: number) => {
        const key = number > 1 ? 'copyNumber' : 'copyName';
        const room = DESIGN_LIMITS.name - say(key, { name: '', number }).length;
        return say(key, { name: list[index].name.slice(0, room).trim(), number });
      };
      const names = list.map((_, before) => nameOf(before + 1));
      const name = names.find(free => !list.some(other => other.name === free)) ?? nameOf(list.length + 1);
      list.splice(index + 1, 0, copyOf(list[index], id, name));
      return id;
    });
  const remove = (at: string) =>
    arrange(at, (list, index) => {
      if (list.length > 1) list.splice(index, 1);
      return list[Math.min(index, list.length - 1)].id;
    });
  const move = (at: string, by: number) =>
    arrange(at, (list, index) => {
      const [moved] = list.splice(index, 1);
      list.splice(index + by, 0, moved);
      return at;
    });

  const rememberImages = (fresh: AttachedImage[]) => {
    if (!fresh.length) return;
    known.current = { ...known.current, ...Object.fromEntries(fresh.map(({ id, url }) => [id, url])) };
    setImages(known.current);
    justAdded.current = [...justAdded.current, ...fresh];
  };
  const addImages = async (picked: File[]) => {
    if (!picked.length || adding) return;
    setAdding(true);
    setRefused(null);
    for (const file of picked) {
      const read = await readAttachedFile(file); // eslint-disable-line no-await-in-loop
      const image = typeof read === 'string' ? undefined : read.image;
      const size = image && (await sizeOf(image.url).catch(() => null)); // eslint-disable-line no-await-in-loop
      if (!size) {
        const reason = typeof read === 'string' ? read : 'image';
        setRefused(t(`aiArtifact.ai.file.${reason}`, { name: file.name, size: MAX_FILE_MB }));
      } else {
        rememberImages([image]);
        // It took a moment to read: it goes on the board that is looked at then.
        const options = { src: image.url, alt: image.name.replace(/\.[^.]+$/, ''), ...size };
        stages.current.get(activeNow.current)?.add('image', options);
      }
    }
    setAdding(false);
  };

  const leave = async () => {
    await onReload();
    onClose();
  };
  const close = async () => {
    stopTyping();
    setLeaving(true);
    if (await save.flush()) await leave();
    else setLeaving(false);
  };
  const boardUnder = (from: string, place: DOMRect) => {
    let most: { area: number; stage: Stage | null } = { area: 0, stage: null };
    stages.current.forEach((stage, id) => {
      const box = stage.overlay.current?.getBoundingClientRect();
      if (id === from || !stage.section || !box) return;
      const wide = Math.min(box.right, place.right) - Math.max(box.left, place.left);
      const high = Math.min(box.bottom, place.bottom) - Math.max(box.top, place.top);
      const area = Math.max(0, wide) * Math.max(0, high);
      if (area > most.area) most = { area, stage };
    });
    return most.stage;
  };
  const backgroundOf = (id: string) => {
    const section = stages.current.get(id)?.section;
    const view = section?.ownerDocument.defaultView;
    return (view && hexOf(view.getComputedStyle(section).backgroundColor)) || '#ffffff';
  };

  return (
    <section
      aria-label={say('stage')}
      className="flex min-w-0 flex-col"
      onPointerDownCapture={() => setBlocked(null)}
      onKeyDown={undoKey}
      onPaste={event => {
        const stage = stages.current.get(activeNow.current);
        if (!stage || stage.typing || ownsKeys(event.target)) return;
        const pictures = pastedImages(event.clipboardData);
        if (pictures.length) {
          event.preventDefault();
          void addImages(pictures);
        } else stage.onPaste(event);
      }}
    >
      <ArtifactToolbar
        editing
        title={
          <Input
            aria-label={t('aiArtifact.edit.title')}
            placeholder={t('aiArtifact.edit.title')}
            className="max-w-2xl text-base font-semibold"
            value={title}
            maxLength={200}
            onChange={event => {
              setTitle(event.target.value);
              write(event.target.value);
            }}
          />
        }
        notice={
          <>
            <div ref={setTools} />
            <SaveProblem save={save} kind="design" onLeave={leave}>
              {refused}
            </SaveProblem>
          </>
        }
      >
        <span role="status" className="text-xs text-muted-foreground max-sm:sr-only">
          {t(`aiArtifact.slides.state.${save.state}`)}
        </span>
        <Button
          variant="ghost"
          size="icon"
          aria-label={t('aiArtifact.slides.undo')}
          title={t('aiArtifact.slides.undo')}
          disabled={!past.current.length}
          onClick={() => undo(false)}
        >
          <Undo2 />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          aria-label={t('aiArtifact.slides.redo')}
          title={t('aiArtifact.slides.redo')}
          disabled={!future.current.length}
          onClick={() => undo(true)}
        >
          <Redo2 />
        </Button>
        {actions}
        <Button disabled={leaving} onClick={() => void close()}>
          {say('done')}
        </Button>
      </ArtifactToolbar>
      <input
        ref={picker}
        type="file"
        multiple
        hidden
        accept={IMAGE_TYPES}
        aria-label={t('aiArtifact.edit.addImage')}
        onChange={event => {
          void addImages(Array.from(event.target.files ?? []));
          event.target.value = '';
        }}
      />
      <div className="flex min-w-0 flex-col gap-2 p-3 sm:px-6">
        {fonts.notice}
        <DesignCanvas
          ref={canvas}
          boards={boards}
          active={active.id}
          onActive={goTo}
          label={t('aiArtifact.new.design')}
          tools={
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={boards.length >= DESIGN_LIMITS.boards}
              title={boards.length >= DESIGN_LIMITS.boards ? say('full', { count: DESIGN_LIMITS.boards }) : undefined}
              onClick={add}
            >
              <Plus />
              {say('add')}
            </Button>
          }
          head={board => {
            const { id } = board;
            return (
              <BoardHead
                board={board}
                active={id === active.id}
                at={boards.indexOf(board)}
                count={boards.length}
                backgroundNow={() => backgroundOf(id)}
                onChange={(facts, tag) => {
                  goTo(id);
                  stopTyping();
                  change(
                    latest.current.map(item => (item.id === id ? withBoard(item, facts) : item)),
                    id,
                    tag,
                  );
                }}
                onMove={by => move(id, by)}
                onCopy={() => copy(id)}
                onRemove={() => remove(id)}
              />
            );
          }}
          draw={board => {
            const { id } = board;
            return (
              <BoardStage
                board={board}
                active={id === active.id}
                images={images}
                known={known}
                stages={stages}
                tools={tools}
                busy={adding}
                onActive={() => goTo(id)}
                onChange={(html, tag) =>
                  change(
                    latest.current.map(item => (item.id === id ? { ...item, html } : item)),
                    id,
                    tag,
                  )
                }
                onImages={pasted =>
                  rememberImages(
                    Object.entries(pasted)
                      .filter(([name]) => !known.current[name])
                      .map(([name, url]) => ({ id: name, name: 'image', url })),
                  )
                }
                onPickImage={() => picker.current?.click()}
                onDropImages={files => void addImages(files)}
                onBlocked={setBlocked}
                onDrawn={page => fonts.check(id, page)}
                boardUnder={place => boardUnder(id, place)}
              />
            );
          }}
        />
      </div>
      {blocked && (
        <p
          role="status"
          className="pointer-events-none sticky bottom-4 z-20 mx-auto -mt-16 max-w-[calc(100%-1.5rem)] rounded-lg bg-foreground px-4 py-2 text-sm text-background shadow-lg"
        >
          {say(`blocked.${blocked}`)}
        </p>
      )}
    </section>
  );
}
