import React, { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ImagePlus } from 'lucide-react';
import { AiArtifactKind } from '@/api/aiArtifactService';
import { commentFailure } from '@/components/comments/commentModel';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { TextField } from '@/components/ui/text-field';
import ArtifactBody from './ArtifactBody';
import { cn } from '@/lib/utils';
import { AttachedImage, IMAGE_TYPES, imageBytes, MAX_SENT_BYTES, pastedImages } from './files/attachedImage';
import { MAX_FILE_MB, readAttachedFile } from './files/attachedFile';
import { ShownImages } from './shownImages';
import ArtifactGrid from './ArtifactGrid';
import ArtifactToolbar from './ArtifactToolbar';
import { dropDraft, keepDraft, keptDraft, lastSave, startSave } from './keptDrafts';
import { CHART_TYPES, contentOf, Draft, draftOf, emptyDraft, GRID_LIMITS, Problem } from './artifactDraft';

type Props = {
  kind: AiArtifactKind;
  /** What is being edited; left out for a new artifact. */
  initial?: { title: string; content: Record<string, unknown>; images?: ShownImages; revision: number };
  /** Someone else's artifact: its version history is the owner's alone. */
  received?: boolean;
  /** Where unsaved text is kept when the editor goes away. */
  keepAs: string;
  /** `base` is the revision this text was written over; undefined for a new artifact. Gives back the artifact id. */
  onSave: (
    title: string,
    content: Record<string, unknown>,
    base: number | undefined,
    images: AttachedImage[],
  ) => Promise<string>;
  /** Called after a save, before the editor closes, to read the result. */
  onSaved?: () => Promise<unknown>;
  /** Leaves the editor after a save. Not called when the person already left. */
  onDone: (id: string) => void;
  /** Called when a save lost to another change. Gives back the revision it lost to. */
  onConflict?: () => Promise<number | undefined>;
  onCancel: () => void;
  /** What the bar offers besides saving. */
  actions?: React.ReactNode;
};

const imagesFull = (error: any) => error?.response?.data?.data?.error === 'AI_ARTIFACT_IMAGES_FULL';

export default function ArtifactEditor({
  kind,
  initial,
  received = false,
  keepAs,
  onSave,
  onSaved,
  onDone,
  onConflict,
  onCancel,
  actions,
}: Props) {
  const { t } = useTranslation();
  const columnName = (column: number) =>
    kind === 'chart'
      ? t('aiArtifact.edit.defaultSeries', { column: Math.max(1, column - 1) })
      : t('aiArtifact.edit.defaultColumn', { column });
  const [kept] = useState(() => keptDraft(keepAs));
  const [start] = useState(
    () =>
      kept?.start ?? {
        title: initial?.title ?? '',
        draft: initial ? draftOf(kind, initial.content) : emptyDraft(kind, columnName),
      },
  );
  const [title, setTitle] = useState(kept?.title ?? start.title);
  const [draft, setDraft] = useState<Draft>(kept?.draft ?? start.draft);
  // Pictures put in since the last save. Only those still named in the text are sent.
  const [added, setAdded] = useState<AttachedImage[]>(kept?.images ?? []);
  const [adding, setAdding] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  // A new value moves the caret to the end; the next word belongs after the picture.
  const caret = useRef<number>();
  useEffect(() => {
    if (caret.current === undefined) return;
    area.current?.focus({ preventScroll: true });
    area.current?.setSelectionRange(caret.current, caret.current);
    caret.current = undefined;
  }, [draft]);
  const written = useRef(draft);
  written.current = draft;
  const images = useMemo(
    () => ({ ...initial?.images, ...Object.fromEntries(added.map(({ id, url }) => [id, url])) }),
    [initial?.images, added],
  );
  // The page may read a newer revision meanwhile, for a new comment. Saving over that one must be the person's
  // choice, so this moves only after they were told of the conflict.
  const [base, setBase] = useState(kept ? kept.base : initial?.revision);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const [problem, setProblem] = useState<Problem | null>(null);
  // Read once: the save may finish between this and the effect that follows it.
  const [earlier] = useState(() => lastSave(keepAs));
  const [saving, setSaving] = useState(earlier !== undefined);
  const [asking, setAsking] = useState(false);
  // A page's scripts run when shown, so its preview waits for a press instead of following every key.
  const [ran, setRan] = useState(start.draft);
  // A paste shows its page at once; typing keeps waiting for a press.
  const pasted = useRef(false);
  const dirty = title !== start.title || draft !== start.draft;

  useEffect(() => {
    if (dirty) keepDraft(keepAs, { title, draft, images: added, start, base });
    // Dropping also forgets the save, and the next editor has to find one that is still running.
    else if (!saving) dropDraft(keepAs);
  }, [keepAs, dirty, saving, title, draft, added, start, base]);
  const cancel = () => {
    dropDraft(keepAs);
    onCancel();
  };

  const latest = useDeferredValue(kind === 'html' ? ran : draft);
  const shownText = latest.kind === 'html' ? latest.text : '';
  const ranText = ran.kind === 'html' ? ran.text : '';
  const typedText = draft.kind === 'html' ? draft.text : '';
  const waiting = kind === 'html' && !shownText.trim() && typedText.trim() !== '';
  const stale = kind === 'html' && ranText.trim() !== '' && typedText !== ranText;
  const preview = useMemo(() => {
    const outcome = kind === 'sheet' || waiting ? null : contentOf(latest);
    return outcome?.content ? (
      <ArtifactBody artifact={{ kind, content: outcome.content, images }} reader="member" />
    ) : (
      <p className="rounded-xl border border-dashed border-border p-6 text-sm text-muted-foreground">
        {waiting
          ? t('aiArtifact.edit.previewWaiting')
          : outcome?.problem && t(`aiArtifact.edit.${outcome.problem.key}`, outcome.problem)}
      </p>
    );
  }, [kind, latest, images, waiting, t]);

  const follow = async (run: Promise<string>) => {
    try {
      const id = await run;
      // This editor may have kept the text again after the save dropped it.
      dropDraft(keepAs);
      await onSaved?.();
      if (mounted.current) onDone(id);
    } catch (error) {
      const { status } = commentFailure(error);
      if (status === 409) {
        const newer = await onConflict?.();
        if (newer) setBase(newer);
      }
      setProblem({
        key:
          status === 409
            ? 'conflict'
            : status === null || status >= 500
            ? 'unconfirmed'
            : [401, 403, 404].includes(status)
            ? 'refused'
            : status === 413
            ? 'tooLarge'
            : imagesFull(error)
            ? 'imagesFull'
            : 'rejected',
      });
      setSaving(false);
    }
  };
  useEffect(() => {
    if (earlier) void follow(earlier);
  }, []);

  const addImages = async (picked: File[]) => {
    if (!picked.length || adding || saving) return;
    setAdding(true);
    setRefused(null);
    // Where the caret is now: a picture takes a moment to read.
    const from = area.current?.selectionStart ?? Infinity;
    const to = area.current?.selectionEnd ?? from;
    const read: AttachedImage[] = [];
    for (const file of picked) {
      const result = await readAttachedFile(file); // eslint-disable-line no-await-in-loop
      if (typeof result !== 'string' && result.image) read.push(result.image);
      else {
        const reason = typeof result === 'string' ? result : 'image';
        setRefused(t(`aiArtifact.ai.file.${reason}`, { name: file.name, size: MAX_FILE_MB }));
      }
    }
    setAdding(false);
    if (!read.length || !mounted.current) return;
    setAdded(known => [...known.filter(({ id }) => !read.some(image => image.id === id)), ...read]);
    const marks = read
      .map(({ id, name }) => {
        const alt = name.replace(/\.[^.]+$/, '').replace(/[[\]<>"&\\]/g, ' ');
        return kind === 'html'
          ? `<img src="vm-image:${id}" alt="${alt}" style="max-width: 100%; height: auto">`
          : `![${alt}](vm-image:${id})`;
      })
      .join('\n\n');
    const now = written.current;
    if (now.kind !== 'document' && now.kind !== 'html') return;
    const next: Draft = { kind: now.kind, text: now.text.slice(0, from) + marks + now.text.slice(to) };
    caret.current = Math.min(from, now.text.length) + marks.length;
    setDraft(next);
    if (next.kind === 'html') setRan(next);
  };

  const save = () => {
    const outcome = contentOf(draft);
    if (!title.trim()) return setProblem({ key: 'noTitle' });
    if (outcome.problem) return setProblem(outcome.problem);
    const named = draft.kind === 'document' || draft.kind === 'html' ? draft.text : '';
    const sent = added.filter(({ id }) => named.includes(`vm-image:${id}`));
    if (sent.reduce((total, image) => total + imageBytes(image), 0) > MAX_SENT_BYTES)
      return setProblem({ key: 'imagesTooLarge' });
    setSaving(true);
    setProblem(null);
    return void follow(startSave(keepAs, onSave(title.trim(), outcome.content, base, sent)));
  };

  return (
    <section aria-label={t(`aiArtifact.new.${kind}`)} className="flex min-w-0 flex-col">
      <ArtifactToolbar
        editing
        title={
          <Input
            aria-label={t('aiArtifact.edit.title')}
            placeholder={t('aiArtifact.edit.title')}
            className="max-w-2xl text-base font-semibold"
            value={title}
            maxLength={200}
            disabled={saving}
            onChange={event => setTitle(event.target.value)}
          />
        }
        notice={
          problem && (
            <p role="alert" className="border-t border-border px-5 py-2 text-destructive">
              {t(`aiArtifact.edit.${received && problem.key === 'conflict' ? 'conflictShared' : problem.key}`, problem)}
            </p>
          )
        }
      >
        {actions}
        <Button variant="outline" disabled={saving} onClick={() => (dirty ? setAsking(true) : cancel())}>
          {t('aiArtifact.edit.cancel')}
        </Button>
        <Button disabled={saving || adding} onClick={save}>
          {t(
            saving
              ? 'aiArtifact.edit.saving'
              : problem?.key === 'conflict'
              ? 'aiArtifact.edit.overwrite'
              : 'aiArtifact.edit.save',
          )}
        </Button>
      </ArtifactToolbar>
      {/* What is typed during a save would not be in it. */}
      <fieldset
        disabled={saving}
        className="@container mx-auto flex w-full min-w-0 max-w-[1440px] flex-col gap-4 p-3 sm:p-6"
      >
        {kept && <p role="status">{t('aiArtifact.edit.restored')}</p>}
        {(draft.kind === 'document' || draft.kind === 'html') && (
          <div className="grid min-w-0 gap-5 @4xl:grid-cols-2">
            <div className="relative flex min-w-0 flex-col gap-3">
              {/* Beside the label: under the field it would be out of sight. */}
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="absolute -top-2 right-0"
                disabled={adding}
                onClick={() => picker.current?.click()}
              >
                <ImagePlus aria-hidden />
                {t(adding ? 'aiArtifact.ai.file.reading' : 'aiArtifact.edit.addImage')}
              </Button>
              <TextField
                multiline
                rows={20}
                label={t(draft.kind === 'document' ? 'aiArtifact.edit.markdown' : 'aiArtifact.edit.html')}
                helperText={t(draft.kind === 'document' ? 'aiArtifact.edit.markdownHint' : 'aiArtifact.edit.htmlHint')}
                value={draft.text}
                spellCheck={false}
                // The picture goes where the caret was, so the text waits for it.
                readOnly={adding}
                inputProps={{ className: 'h-[var(--artifact-height)] w-full overflow-y-auto bg-background font-mono' }}
                inputRef={area}
                onPaste={event => {
                  const pictures = pastedImages(event.clipboardData);
                  if (pictures.length) {
                    event.preventDefault();
                    void addImages(pictures);
                    return;
                  }
                  pasted.current = true;
                  // A paste that changes nothing has no change event to end it.
                  window.setTimeout(() => (pasted.current = false));
                }}
                onChange={event => {
                  const next: Draft = { kind: draft.kind, text: event.target.value };
                  setDraft(next);
                  if (pasted.current && next.kind === 'html') setRan(next);
                  pasted.current = false;
                }}
              />
              <input
                ref={picker}
                type="file"
                multiple
                hidden
                accept={IMAGE_TYPES}
                aria-label={t('aiArtifact.edit.addImage')}
                onChange={event => {
                  void addImages(Array.from(event.target.files ?? []));
                  // Picking the same file again must count as a change.
                  event.target.value = '';
                }}
              />
              {refused && (
                <p role="alert" className="text-sm break-words text-destructive">
                  {refused}
                </p>
              )}
            </div>
            <div className="flex min-w-0 flex-col gap-3">
              <div className="flex min-h-5 items-center justify-between gap-3">
                <h2 className="text-sm font-medium">{t('aiArtifact.edit.preview')}</h2>
                {draft.kind === 'html' && (
                  <div className="flex min-w-0 items-center gap-3">
                    {stale && (
                      <span role="status" className="text-xs text-muted-foreground">
                        {t('aiArtifact.edit.previewStale')}
                      </span>
                    )}
                    <Button variant="outline" size="sm" onClick={() => setRan(draft)}>
                      {t('aiArtifact.edit.runPreview')}
                    </Button>
                  </div>
                )}
              </div>
              {preview}
            </div>
          </div>
        )}
        {(draft.kind === 'sheet' || draft.kind === 'chart') && (
          <div className={cn('grid min-w-0 items-start gap-5', draft.kind === 'chart' && '@4xl:grid-cols-2')}>
            <div className="flex min-w-0 flex-col gap-4">
              {draft.kind === 'chart' && (
                <div role="group" aria-label={t('aiArtifact.edit.chartType')} className="flex flex-wrap gap-2">
                  {CHART_TYPES.map(chartType => (
                    <Button
                      key={chartType}
                      size="sm"
                      variant={draft.chartType === chartType ? 'default' : 'outline'}
                      aria-pressed={draft.chartType === chartType}
                      onClick={() => setDraft({ ...draft, chartType })}
                    >
                      {t(`aiArtifact.edit.${chartType}`)}
                    </Button>
                  ))}
                </div>
              )}
              <ArtifactGrid
                grid={draft.grid}
                onChange={grid => setDraft({ ...draft, grid })}
                limit={GRID_LIMITS[draft.kind]}
                labelHeading={draft.kind === 'chart' ? t('aiArtifact.category') : undefined}
                columnName={columnName}
              />
            </div>
            {draft.kind === 'chart' && (
              <div className="flex min-w-0 flex-col gap-3">
                <h2 className="flex min-h-8 items-center text-sm font-medium">{t('aiArtifact.edit.preview')}</h2>
                {preview}
              </div>
            )}
          </div>
        )}
      </fieldset>
      <AlertDialog open={asking} onOpenChange={setAsking}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('aiArtifact.edit.discardTitle')}</AlertDialogTitle>
            <AlertDialogDescription>{t('aiArtifact.edit.discardDescription')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('aiArtifact.edit.keep')}</AlertDialogCancel>
            <AlertDialogAction onClick={cancel}>{t('aiArtifact.edit.discard')}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
