import React, { useEffect, useRef, useState } from 'react';
import { Redo2, Undo2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { AiArtifactDetail } from '@/api/aiArtifactService';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import ArtifactToolbar from '../ArtifactToolbar';
import { Form, Saved, useAutosave } from '../autosave';
import { AttachedImage, IMAGE_TYPES } from '../files/attachedImage';
import { MAX_FILE_MB, readAttachedFile } from '../files/attachedFile';
import { keptDraft } from '../keptDrafts';
import { readMarkdown } from '../readMarkdown';
import SaveProblem from '../SaveProblem';
import type { ShownImages } from '../shownImages';
import DocumentPage, { PageHandle } from './DocumentPage';

type Props = {
  artifact: AiArtifactDetail;
  keepAs: string;
  /** What the bar offers besides editing. */
  actions: React.ReactNode;
  /** Reads the artifact again. */
  onReload: () => Promise<unknown>;
  onSaved?: (saved: Saved) => void;
  onClose: () => void;
  /** Hears what is on the page, a moment after it changes. */
  onText?: (markdown: string) => void;
};

const DOCUMENT: Form = {
  textOf: content => String(content.markdown),
  contentOf: markdown => ({ markdown }),
  draftOf: text => ({ kind: 'document', text }),
  limit: 200_000,
};

/** Every letter would make the screen find the places of all comments again. */
const TOLD_MS = 500;

/** A document written as it will be read, or as Markdown, and saved as one goes. */
export default function DocumentEditor({ artifact, keepAs, actions, onReload, onSaved, onClose, onText }: Props) {
  const { t } = useTranslation();
  const [earlier] = useState(() => {
    const draft = keptDraft(keepAs);
    return draft?.draft.kind === 'document' ? { ...draft, text: draft.draft.text } : undefined;
  });
  const [title, setTitle] = useState(earlier?.title ?? artifact.title);
  const [text, setText] = useState(earlier?.text ?? DOCUMENT.textOf(artifact.content));
  const written = useRef({ title, text });
  const images = useRef<ShownImages>({
    ...artifact.images,
    ...Object.fromEntries((earlier?.images ?? []).map(({ id, url }) => [id, url])),
  });
  // Some texts keep the parser busy for minutes. Those are first tried in a worker, and stay Markdown.
  const [mode, setMode] = useState<'opening' | 'page' | 'markdown'>('opening');
  const [tooHeavy, setTooHeavy] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [can, setCan] = useState({ undo: false, redo: false });
  const [bar, setBar] = useState<HTMLDivElement | null>(null);
  const page = useRef<PageHandle>(null);
  const picker = useRef<HTMLInputElement>(null);
  const save = useAutosave({
    form: DOCUMENT,
    artifact,
    keepAs,
    onSaved,
    kept: earlier && {
      written: { title: earlier.title, text: earlier.text },
      base: earlier.base ?? artifact.revision,
      images: earlier.images ?? [],
    },
  });

  useEffect(() => {
    if (mode !== 'opening') return undefined;
    return readMarkdown(written.current.text, answer => {
      setTooHeavy('error' in answer);
      setMode('error' in answer ? 'markdown' : 'page');
    });
  }, [mode]);

  const telling = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => {
    onText?.(written.current.text);
    return () => clearTimeout(telling.current);
  }, []);
  const write = (change: Partial<typeof written.current>, added?: AttachedImage[]) => {
    written.current = { ...written.current, ...change };
    clearTimeout(telling.current);
    telling.current = setTimeout(() => onText?.(written.current.text), TOLD_MS);
    setRefused(null);
    save.write(written.current, added);
  };
  const justAdded = useRef<AttachedImage[]>([]);
  // Pastes and drops may overlap, and the page stays busy until the last read ends.
  const reading = useRef(0);
  const readImages = async (files: File[]) => {
    reading.current += 1;
    setAdding(true);
    setRefused(null);
    const read: AttachedImage[] = [];
    try {
      for (const file of files) {
        const result = await readAttachedFile(file); // eslint-disable-line no-await-in-loop
        if (typeof result !== 'string' && result.image) read.push(result.image);
        else {
          const reason = typeof result === 'string' ? result : 'image';
          setRefused(t(`aiArtifact.ai.file.${reason}`, { name: file.name, size: MAX_FILE_MB }));
        }
      }
    } finally {
      reading.current -= 1;
      setAdding(reading.current > 0);
    }
    images.current = { ...images.current, ...Object.fromEntries(read.map(({ id, url }) => [id, url])) };
    justAdded.current = read;
    return read.map(({ id, name }) => ({ url: `vm-image:${id}`, alt: name.replace(/\.[^.]+$/, '') }));
  };

  const leave = async () => {
    await onReload();
    onClose();
  };
  const close = async () => {
    setLeaving(true);
    if (await save.flush()) await leave();
    else setLeaving(false);
  };

  return (
    <section aria-label={t('aiArtifact.new.document')} className="flex min-w-0 flex-col">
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
              write({ title: event.target.value });
            }}
          />
        }
        notice={
          <>
            <div ref={setBar} />
            <SaveProblem save={save} kind="document" onLeave={leave}>
              {refused ?? (tooHeavy && t('aiArtifact.document.tooHeavy'))}
            </SaveProblem>
          </>
        }
      >
        <span role="status" className="text-xs text-muted-foreground max-sm:sr-only">
          {t(`aiArtifact.slides.state.${save.state}`)}
        </span>
        {mode === 'page' && (
          <>
            <Button
              variant="ghost"
              size="icon"
              aria-label={t('aiArtifact.slides.undo')}
              title={t('aiArtifact.slides.undo')}
              disabled={!can.undo}
              onClick={() => page.current?.undo()}
            >
              <Undo2 />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              aria-label={t('aiArtifact.slides.redo')}
              title={t('aiArtifact.slides.redo')}
              disabled={!can.redo}
              onClick={() => page.current?.redo()}
            >
              <Redo2 />
            </Button>
          </>
        )}
        <Button
          variant="outline"
          aria-pressed={mode === 'markdown'}
          disabled={mode === 'opening' || adding}
          onClick={() => {
            setText(written.current.text);
            setRefused(null);
            setMode(mode === 'markdown' ? 'opening' : 'markdown');
          }}
        >
          {t(mode === 'markdown' ? 'aiArtifact.document.asPage' : 'aiArtifact.document.asMarkdown')}
        </Button>
        {actions}
        <Button disabled={leaving || adding} onClick={() => void close()}>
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
          void page.current?.add(Array.from(event.target.files ?? []));
          // Picking the same file again must count as a change.
          event.target.value = '';
        }}
      />
      {mode === 'opening' && (
        <p role="status" className="p-6 text-muted-foreground">
          {t('aiArtifact.loading')}
        </p>
      )}
      {mode === 'page' && (
        <DocumentPage
          ref={page}
          markdown={written.current.text}
          images={() => images.current}
          bar={bar}
          busy={adding}
          onChange={next => {
            write({ text: next }, justAdded.current);
            justAdded.current = [];
          }}
          onRefused={() => setRefused(t('aiArtifact.document.refused'))}
          onImages={readImages}
          onPickImage={() => picker.current?.click()}
          onSteps={setCan}
        />
      )}
      {mode === 'markdown' && (
        <div className="mx-auto w-full max-w-[1280px] p-3 sm:p-6">
          <Textarea
            aria-label={t('aiArtifact.edit.markdown')}
            className="min-h-[60dvh] bg-background font-mono"
            spellCheck={false}
            value={text}
            onChange={event => {
              setText(event.target.value);
              write({ text: event.target.value });
            }}
          />
          <p className="mt-2 text-sm text-muted-foreground">{t('aiArtifact.edit.markdownHint')}</p>
        </div>
      )}
    </section>
  );
}
