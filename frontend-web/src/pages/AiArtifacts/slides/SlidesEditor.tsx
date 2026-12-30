import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Play, Redo2, Undo2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { AiArtifactDetail } from '@/api/aiArtifactService';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import ArtifactToolbar from '../ArtifactToolbar';
import { Saved, SaveState, SLIDES, useAutosave } from '../autosave';
import { AttachedImage, IMAGE_TYPES, isImage, pastedImages } from '../files/attachedImage';
import { MAX_FILE_MB, readAttachedFile } from '../files/attachedFile';
import { keptDraft } from '../keptDrafts';
import type { ShownImages } from '../shownImages';
import { deckText, freeId, isSkipped, namedImages, notesOf, readDeck, withId, withSkipped } from './deck';
import { hexOf, sectionOf } from './edit';
import FormatBar from './FormatBar';
import { Layout, Look, newSlide, PLAIN, Words } from './layouts';
import Present from './Present';
import SlideFrame from './SlideFrame';
import SlideList from './SlideList';
import StageOverlay from './StageOverlay';
import { useStage } from './useStage';

type Props = {
  artifact: AiArtifactDetail;
  keepAs: string;
  /** What the bar offers besides editing. */
  actions: React.ReactNode;
  /** Where the slide that is looked at is kept, for the reader view and back. */
  at?: React.MutableRefObject<number>;
  /** Reads the artifact again. */
  onReload: () => Promise<unknown>;
  onSaved?: (saved: Saved) => void;
  onClose: () => void;
};
type Step = { slides: string[]; at: number };

const STEPS = 200;
/** What the person has to do something about. The other states pass on their own. */
const STUCK: SaveState[] = ['conflict', 'refused', 'noTitle', 'tooLong', 'imagesTooLarge', 'rejected'];

export function slideWords(t: (key: string) => string): Words {
  const say = (key: string) => t(`aiArtifact.slides.words.${key}`);
  return {
    title: say('title'),
    subtitle: say('subtitle'),
    heading: say('heading'),
    point: say('point'),
    column: say('column'),
    value: say('value'),
    quote: say('quote'),
    source: say('source'),
  };
}

/** A field of the page has its own undo and paste. */
const ownsKeys = (target: EventTarget) => /^(INPUT|TEXTAREA)$/.test((target as Element).tagName);

/** A new slide takes the colours of the one that is looked at. */
function lookOf(section: HTMLElement | null): Look {
  if (!section) return PLAIN;
  const { backgroundColor, color } = section.ownerDocument.defaultView.getComputedStyle(section);
  return {
    background: hexOf(backgroundColor) ?? PLAIN.background,
    color: hexOf(color) ?? PLAIN.color,
    accent: PLAIN.accent,
  };
}

const sizeOf = async (url: string) => {
  const picture = new Image();
  picture.src = url;
  await picture.decode();
  return { width: picture.naturalWidth, height: picture.naturalHeight };
};

/** Slides changed by hand, on the slide itself, and saved as one goes. */
export default function SlidesEditor({ artifact, keepAs, actions, at: kept, onReload, onSaved, onClose }: Props) {
  const { t } = useTranslation();
  const [earlier] = useState(() => {
    const draft = keptDraft(keepAs);
    return draft?.draft.kind === 'slides' ? { ...draft, html: draft.draft.text } : undefined;
  });
  const [start] = useState(() => readDeck(earlier?.html ?? String(artifact.content.html)));
  const { style } = start;
  const [title, setTitle] = useState(earlier?.title ?? artifact.title);
  const [now, setNow] = useState<Step>(() => ({
    slides: start.slides,
    at: Math.min(kept?.current ?? 0, start.slides.length - 1),
  }));
  // One press may end the typing and then do its own work, before anything is drawn again.
  const latest = useRef(now);
  const past = useRef<Step[]>([]);
  const future = useRef<Step[]>([]);
  const lastTag = useRef<string>();
  const [images, setImages] = useState<ShownImages>(() => ({
    ...artifact.images,
    ...Object.fromEntries((earlier?.images ?? []).map(({ id, url }) => [id, url])),
  }));
  const known = useRef(images);
  const [presenting, setPresenting] = useState(false);
  const [adding, setAdding] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const [leaving, setLeaving] = useState(false);
  // The notes are drawn from here again when another slide may stand in this place, and not after each letter.
  const [drawnNotes, setDrawnNotes] = useState(0);
  const picker = useRef<HTMLInputElement>(null);
  const standing = useRef<string | null>(null);
  const save = useAutosave({
    form: SLIDES,
    artifact,
    keepAs,
    onSaved,
    kept: earlier && {
      written: { title: earlier.title, text: earlier.html },
      base: earlier.base ?? artifact.revision,
      images: earlier.images ?? [],
    },
  });

  const show = (step: Step, name = title, added: AttachedImage[] = []) => {
    latest.current = step;
    setNow(step);
    if (kept) kept.current = step.at;
    save.write({ title: name, text: deckText({ style, slides: step.slides }) }, added);
  };
  const change = (step: Step, tag?: string, added?: AttachedImage[]) => {
    if (!tag || tag !== lastTag.current) past.current = [...past.current, latest.current].slice(-STEPS);
    lastTag.current = tag;
    future.current = [];
    show(step, title, added);
  };
  const undo = (redo: boolean) => {
    const [from, to] = redo ? [future, past] : [past, future];
    const step = from.current[from.current.length - 1];
    if (!step) return;
    from.current = from.current.slice(0, -1);
    to.current = [...to.current, latest.current];
    lastTag.current = undefined;
    setDrawnNotes(value => value + 1);
    show(step);
  };

  const undoKey = (event: KeyboardEvent) => {
    const key = event.key.toLowerCase();
    if (!(event.metaKey || event.ctrlKey) || !['z', 'y'].includes(key)) return;
    // After a slide was removed, nothing on the page has the keyboard.
    if (event.target !== document.body && !place.current?.contains(event.target as Node)) return;
    if (ownsKeys(event.target)) return;
    event.preventDefault();
    undo(event.shiftKey || key === 'y');
  };
  const place = useRef<HTMLElement>(null);
  const onUndoKey = useRef(undoKey);
  onUndoKey.current = undoKey;
  useEffect(() => {
    const listen = (event: KeyboardEvent) => onUndoKey.current(event);
    document.addEventListener('keydown', listen);
    return () => document.removeEventListener('keydown', listen);
  }, []);

  const slide = now.slides[now.at];
  const justAdded = useRef<AttachedImage[]>([]);
  const stage = useStage({
    skipped: isSkipped(slide),
    images,
    onImages: pasted => {
      const fresh = Object.entries(pasted).filter(([id]) => !known.current[id]);
      if (!fresh.length) return;
      known.current = { ...known.current, ...Object.fromEntries(fresh) };
      setImages(known.current);
      justAdded.current = fresh.map(([id, url]) => ({ id, name: 'image', url }));
    },
    onChange: (text, tag) => {
      const { slides, at } = latest.current;
      const named = namedImages(text, known.current);
      if (named === slides[at]) return;
      standing.current = named;
      change({ slides: slides.map((item, index) => (index === at ? named : item)), at }, tag, justAdded.current);
      justAdded.current = [];
    },
  });

  const go = (to: number) => {
    stage.stopTyping();
    lastTag.current = undefined;
    latest.current = { ...latest.current, at: to };
    setNow(latest.current);
    if (kept) kept.current = to;
  };
  /** Puts slides in, takes them out or orders them. `make` may change the list it is given. */
  const arrange = (make: (slides: string[], at: number) => number) => {
    stage.stopTyping();
    const slides = [...latest.current.slides];
    change({ at: make(slides, latest.current.at), slides });
    setDrawnNotes(value => value + 1);
  };
  const add = (layout: Layout) =>
    arrange((slides, at) => {
      const next = newSlide(layout, slideWords(t), lookOf(stage.page && sectionOf(stage.page)), freeId(slides));
      slides.splice(at + 1, 0, next);
      return at + 1;
    });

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
        known.current = { ...known.current, [image.id]: image.url };
        setImages(known.current);
        justAdded.current = [image];
        current.current.add('image', { src: image.url, alt: image.name.replace(/\.[^.]+$/, ''), ...size });
      }
    }
    setAdding(false);
  };
  // A picture takes a moment to read: it goes on the slide that is there then.
  const current = useRef(stage);
  current.current = stage;

  const close = async () => {
    stage.stopTyping();
    setLeaving(true);
    if (await save.flush()) {
      await onReload();
      onClose();
    } else setLeaving(false);
  };
  const drop = async () => {
    save.discard();
    await onReload();
    onClose();
  };

  const notes = useMemo(() => notesOf(slide), [now.at, drawnNotes]);
  const stuck = STUCK.includes(save.state);
  return (
    <section
      ref={place}
      aria-label={t('aiArtifact.new.slides')}
      className="flex min-w-0 flex-col"
      onPaste={event => {
        if (stage.typing || ownsKeys(event.target)) return;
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
              show(latest.current, event.target.value);
            }}
          />
        }
        notice={
          <>
            <FormatBar stage={stage} busy={adding} onImage={() => picker.current?.click()} />
            {(stuck || refused) && (
              <div
                role="alert"
                className="flex flex-wrap items-center gap-2 border-b border-border px-5 py-2 text-destructive"
              >
                <p className="min-w-0 flex-1 basis-60">{stuck ? t(`aiArtifact.slides.state.${save.state}Why`) : refused}</p>
                {save.state === 'conflict' && (
                  <Button size="sm" onClick={() => void save.overwrite()}>
                    {t('aiArtifact.edit.overwrite')}
                  </Button>
                )}
                {stuck && (
                  <Button size="sm" variant="outline" onClick={() => void drop()}>
                    {t(save.state === 'conflict' ? 'aiArtifact.slides.takeNewer' : 'aiArtifact.slides.leaveUnsaved')}
                  </Button>
                )}
              </div>
            )}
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
        <Button
          variant="outline"
          onClick={() => {
            stage.stopTyping();
            setPresenting(true);
          }}
        >
          <Play />
          <span className="max-sm:hidden">{t('aiArtifact.slides.present')}</span>
        </Button>
        <Button disabled={leaving} onClick={() => void close()}>
          {t('aiArtifact.slides.done')}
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
      <div className="mx-auto flex w-full min-w-0 max-w-[1440px] flex-col gap-4 p-3 sm:flex-row sm:p-6">
        <SlideList
          deck={{ style, slides: now.slides }}
          images={images}
          at={now.at}
          onGo={go}
          onAdd={add}
          onMove={(from, to) =>
            arrange(slides => {
              const [moved] = slides.splice(from, 1);
              slides.splice(to, 0, moved);
              return to;
            })
          }
          onDuplicate={index =>
            arrange(slides => {
              slides.splice(index + 1, 0, withId(slides[index], freeId(slides)));
              return index + 1;
            })
          }
          onSkip={index =>
            arrange((slides, at) => {
              slides.splice(index, 1, withSkipped(slides[index], !isSkipped(slides[index])));
              return at;
            })
          }
          onRemove={index =>
            arrange((slides, at) => {
              slides.splice(index, 1);
              return Math.min(index < at ? at - 1 : at, slides.length - 1);
            })
          }
        />
        <div className="mx-auto flex w-full min-w-0 max-w-(--slide-width) flex-1 flex-col gap-3">
          <div
            onDragOver={event => event.dataTransfer.types.includes('Files') && event.preventDefault()}
            onDrop={event => {
              const files = Array.from(event.dataTransfer.files);
              if (!files.length) return;
              event.preventDefault();
              void addImages(files.filter(isImage));
            }}
          >
            <SlideFrame
              open={!!stage.typing}
              style={style}
              slide={slide}
              images={images}
              standing={standing}
              onDrawn={stage.onDrawn}
              title={t('aiArtifact.slides.slide', { number: now.at + 1 })}
              className="rounded-lg shadow-sm ring-1 ring-border"
            >
              {scale => <StageOverlay stage={stage} scale={scale} />}
            </SlideFrame>
          </div>
          <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground">
            {t('aiArtifact.slides.notes')}
            <Textarea
              key={`${now.at}:${drawnNotes}`}
              defaultValue={notes}
              // They are written into the slide, which takes a moment to load.
              disabled={!stage.page}
              rows={3}
              className="bg-background text-sm font-normal text-foreground"
              placeholder={t('aiArtifact.slides.notesHint')}
              onChange={event => stage.notes(event.target.value)}
            />
          </label>
        </div>
      </div>
      {presenting && (
        <Present
          deck={{ style, slides: now.slides }}
          images={images}
          from={now.at}
          onClose={to => {
            setPresenting(false);
            go(to);
          }}
        />
      )}
    </section>
  );
}
