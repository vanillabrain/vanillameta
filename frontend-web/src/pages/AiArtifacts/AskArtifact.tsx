import React, { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Paperclip, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { AiChoice, aiChoiceTarget, aiStatusLabel, refreshAiStatus } from '@/api/aiStatus';
import { notifyAiUsageChanged } from '@/api/usageService';
import { useAiStatus } from '@/hooks/useAiStatus';
import { AskFailure, askFailure } from './askOutcome';
import { MetricSource, metricSources } from './artifactMetrics';
import { AttachedImage, pastedImages } from './files/attachedImage';
import { AttachedFile, FILE_TYPES, MAX_FILES, MAX_FILE_MB, readAttachedFile } from './files/attachedFile';

/** What goes to the server of a file that was picked. */
export type SentFile = Pick<AttachedFile, 'name' | 'text'>;

/** What goes along with the text. */
export type AskExtras = { files?: SentFile[]; images?: AttachedImage[]; metricSource?: number };

const PICKED_AI = 'vanillameta:picked-ai';

type Props = {
  label: string;
  placeholder: string;
  submit: string;
  /** Sends the text. Resolves true when the request is done (the text and the files are then cleared); false keeps them. A throw keeps it too and shows why. */
  run: (instruction: string, signal: AbortSignal, ai?: AiChoice, extras?: AskExtras) => Promise<boolean>;
  /** Example requests; picking one fills the text. */
  examples?: string[];
  /** Nothing at all when the AI is not connected, instead of a line about it. */
  quietWhenOff?: boolean;
  /** Shown after a failure, and wording for the case where the result is not known. */
  copy: Record<AskFailure['kind'], string>;
  /** Tells the screen while a request runs, so it can hold back what would clash with it. */
  onBusyChange?: (busy: boolean) => void;
  /** Holds sending back while the screen changes the artifact in another way. */
  hold?: boolean;
  /** The answer has started to come in. */
  writing?: boolean;
  /** The marked words that the request is about. */
  about?: string;
  /** They are from an earlier version, so nothing is sent until they are marked again or taken out. */
  aboutOutdated?: boolean;
  onAboutRemove?: () => void;
  /** A request the screen wrote for the person to read, change and send. A new object takes its place, and null takes it out. */
  proposal?: { text: string } | null;
  className?: string;
};

/** One request in plain words: the text, the send button, progress and a way to stop. */
export default function AskArtifact({
  label,
  placeholder,
  submit,
  run,
  examples,
  quietWhenOff,
  copy,
  onBusyChange,
  hold: held,
  writing,
  about,
  aboutOutdated,
  onAboutRemove,
  proposal,
  className,
}: Props) {
  const { t } = useTranslation();
  const hold = held || (!!about && aboutOutdated);
  const status = useAiStatus();
  const id = useId();
  const [text, setText] = useState('');
  const [files, setFiles] = useState<AttachedFile[]>([]);
  const [reading, setReading] = useState(false);
  const [sources, setSources] = useState<MetricSource[]>([]);
  const [source, setSource] = useState<number>();
  const sourceId = useId();
  const [refused, setRefused] = useState<string[]>([]);
  const picker = useRef<HTMLInputElement>(null);
  const request = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (about) request.current?.focus({ preventScroll: true });
  }, [about]);
  useEffect(() => {
    if (!proposal) return undefined;
    // What the person has typed stays.
    setText(typed => (typed.trim() ? `${typed.trimEnd()}\n${proposal.text}` : proposal.text));
    request.current?.focus({ preventScroll: true });
    return () => setText(typed => typed.replace(proposal.text, () => '').trimEnd());
  }, [proposal]);
  const [busy, setBusy] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [failure, setFailure] = useState<string | null>(null);
  const controller = useRef<AbortController | null>(null);
  const choices = status?.choices ?? [];
  const aiId = useId();
  const [picked, setPicked] = useState(() => localStorage.getItem(PICKED_AI));
  // An AI that is gone falls back to the default, which the select and the line under it then name.
  const ai = choices.find(choice => choice.id === picked) ?? choices[0];
  const pick = (next: string) => {
    setPicked(next);
    // The default is kept as "no choice": its id changes when an administrator saves it again.
    if (next === choices[0]?.id) localStorage.removeItem(PICKED_AI);
    else localStorage.setItem(PICKED_AI, next);
  };
  const off = status !== null && !status.configured;

  useEffect(() => {
    if (!status?.configured) return undefined;
    const reading = new AbortController();
    // Without the list the form works as before, and there is nothing to pick.
    metricSources(reading.signal).then(setSources, () => undefined);
    return () => reading.abort();
  }, [status?.configured]);

  // Leaving the screen stops a request still running.
  useEffect(() => () => controller.current?.abort(), []);
  const busyChanged = useRef(onBusyChange);
  busyChanged.current = onBusyChange;
  useEffect(() => {
    busyChanged.current?.(busy);
  }, [busy]);
  useEffect(() => {
    if (!busy) return undefined;
    const started = Date.now();
    const timer = window.setInterval(() => setSeconds(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => window.clearInterval(timer);
  }, [busy]);

  if (off && quietWhenOff) return null;

  const attach = async (picked: File[]) => {
    if (!picked.length || busy || reading || off) return;
    setReading(true);
    setRefused([]);
    const problems: string[] = [];
    const read: AttachedFile[] = [];
    const room = MAX_FILES - files.length;
    if (picked.length > room) problems.push(t('aiArtifact.ai.file.count', { count: MAX_FILES }));
    try {
      // One after another: reading a large workbook takes much memory.
      for (const file of picked.slice(0, room)) {
        // eslint-disable-next-line no-await-in-loop
        const result = await readAttachedFile(file);
        if (typeof result === 'string')
          problems.push(t(`aiArtifact.ai.file.${result}`, { name: file.name, size: MAX_FILE_MB }));
        else read.push(result);
      }
    } finally {
      setFiles(known => [...known, ...read]);
      setRefused(problems);
      setReading(false);
    }
  };

  const send = async () => {
    const instruction = text.trim();
    if (!instruction || busy || reading || off || hold) return;
    const current = new AbortController();
    controller.current = current;
    setBusy(true);
    setSeconds(0);
    setFailure(null);
    setRefused([]);
    const texts = files.filter(file => !file.image);
    const images = files.flatMap(file => file.image ?? []);
    let done = false;
    try {
      // While the AIs are unknown the remembered one is still asked for; the server refuses it if it is gone.
      const target = ai ?? (picked ? { id: picked, name: null, provider: null, model: null } : undefined);
      done = await run(instruction, current.signal, target, {
        files: texts.length ? texts.map(({ name, text: words }) => ({ name, text: words })) : undefined,
        images: images.length ? images : undefined,
        metricSource: source,
      });
      if (done) {
        setText('');
        setFiles([]);
      }
    } catch (cause) {
      const reason = askFailure(cause, current.signal.aborted);
      setFailure(reason.message ?? copy[reason.kind]);
    } finally {
      controller.current = null;
      notifyAiUsageChanged();
      // The AIs may have changed since the page was opened.
      if (!done) void refreshAiStatus();
      setBusy(false);
    }
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    // Enter sends; Shift+Enter is a new line; the Enter that ends an IME composition is not a send.
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    void send();
  };

  return (
    <div
      className={cn('flex min-w-0 flex-col gap-2', className)}
      onDragOver={event => {
        if (event.dataTransfer.types.includes('Files')) event.preventDefault();
      }}
      onDrop={event => {
        if (!event.dataTransfer.types.includes('Files')) return;
        // Otherwise the browser leaves the page and opens the file.
        event.preventDefault();
        void attach(Array.from(event.dataTransfer.files));
      }}
    >
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      {about && (
        <div className="flex min-w-0 items-start gap-2 rounded-md border border-border bg-background py-1 pr-1 pl-3 text-sm">
          <p className="min-w-0 flex-1 py-1">
            <span className="block text-xs text-muted-foreground">{t('aiArtifact.ai.selected')}</span>
            {/* All of it is shown: a web page can say itself what is marked in it. */}
            <span className="block max-h-20 overflow-y-auto break-words whitespace-pre-line">{about}</span>
            {aboutOutdated && !busy && (
              <span role="status" className="block text-destructive">
                {t('aiArtifact.ai.selectedOutdated')}
              </span>
            )}
          </p>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            disabled={busy}
            aria-label={t('aiArtifact.ai.selectedRemove')}
            onClick={onAboutRemove}
          >
            <X aria-hidden />
          </Button>
        </div>
      )}
      <Textarea
        ref={request}
        id={id}
        value={text}
        onChange={event => setText(event.target.value)}
        onKeyDown={onKeyDown}
        onPaste={event => {
          const images = pastedImages(event.clipboardData);
          if (!images.length) return;
          event.preventDefault();
          void attach(images);
        }}
        placeholder={placeholder}
        rows={2}
        maxLength={4000}
        disabled={off}
        className="min-h-16 w-full min-w-0 bg-background"
      />
      {files.length > 0 && (
        <ul aria-label={t('aiArtifact.ai.file.list')} className="flex min-w-0 flex-col gap-1">
          {files.map((file, index) => (
            <li
              // The same file may be attached twice, so its place tells it apart.
              key={`${index}:${file.name}`}
              className="flex min-w-0 items-center gap-2 rounded-md border border-border bg-background py-1 pr-1 pl-3 text-sm"
            >
              {file.image && (
                <img src={file.image.url} alt="" className="size-10 shrink-0 rounded border border-border object-cover" />
              )}
              <span className="min-w-0 flex-1">
                <span className="block truncate" title={file.name}>
                  {file.name}
                </span>
                {file.partial && (
                  <span className="block text-xs text-muted-foreground">{t('aiArtifact.ai.file.partial')}</span>
                )}
                {file.hidden && (
                  <span className="block text-xs text-muted-foreground">{t('aiArtifact.ai.file.hidden')}</span>
                )}
              </span>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                disabled={busy}
                aria-label={t('aiArtifact.ai.file.remove', { name: file.name })}
                onClick={() => setFiles(known => known.filter(item => item !== file))}
              >
                <X aria-hidden />
              </Button>
            </li>
          ))}
        </ul>
      )}
      {refused.length > 0 && (
        <div role="alert" className="flex min-w-0 flex-col gap-1 text-sm break-words text-destructive">
          {refused.map(message => (
            <p key={message}>{message}</p>
          ))}
        </div>
      )}
      {examples && examples.length > 0 && (
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="text-xs text-muted-foreground">{t('aiArtifact.ai.examples')}</span>
          {examples.map(example => (
            <Button
              key={example}
              type="button"
              variant="outline"
              size="sm"
              className="h-auto max-w-full whitespace-normal"
              disabled={busy || off}
              onClick={() => setText(example)}
            >
              {example}
            </Button>
          ))}
        </div>
      )}
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        {choices.length > 1 && (
          <>
            <label htmlFor={aiId} className="sr-only">
              {t('aiArtifact.ai.choose')}
            </label>
            <NativeSelect
              id={aiId}
              className="max-w-full min-w-0"
              value={ai.id}
              disabled={busy}
              onChange={event => pick(event.target.value)}
            >
              {choices.map(choice => (
                <NativeSelectOption key={choice.id} value={choice.id}>
                  {choice.name ?? aiChoiceTarget(choice)}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </>
        )}
        {sources.length > 0 && (
          <>
            <label htmlFor={sourceId} className="sr-only">
              {t('aiArtifact.metrics.pick')}
            </label>
            <NativeSelect
              id={sourceId}
              className="max-w-full min-w-0"
              value={source ?? ''}
              disabled={busy || off}
              onChange={event => setSource(Number(event.target.value) || undefined)}
            >
              <NativeSelectOption value="">{t('aiArtifact.metrics.none')}</NativeSelectOption>
              {sources.map(({ id: value, name }) => (
                <NativeSelectOption key={value} value={value}>
                  {name}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </>
        )}
        <Button type="button" disabled={busy || reading || off || hold || !text.trim()} onClick={() => void send()}>
          {submit}
        </Button>
        <input
          ref={picker}
          type="file"
          multiple
          hidden
          accept={FILE_TYPES}
          aria-label={t('aiArtifact.ai.file.attach')}
          onChange={event => {
            void attach(Array.from(event.target.files ?? []));
            // Picking the same file again must count as a change.
            event.target.value = '';
          }}
        />
        <Button
          type="button"
          variant="outline"
          disabled={busy || reading || off || files.length >= MAX_FILES}
          onClick={() => picker.current?.click()}
        >
          <Paperclip aria-hidden />
          {t(reading ? 'aiArtifact.ai.file.reading' : 'aiArtifact.ai.file.attach')}
        </Button>
        {busy && (
          <>
            <p role="status" className="text-sm text-muted-foreground">
              {t(writing ? 'aiArtifact.ai.running' : 'aiArtifact.ai.waiting', { seconds })}
            </p>
            <Button type="button" variant="outline" onClick={() => controller.current?.abort()}>
              {t('aiArtifact.ai.stop')}
            </Button>
          </>
        )}
      </div>
      {off ? (
        <p role="status" className="text-sm text-muted-foreground">
          {t('aiArtifact.ai.notConnected')}
        </p>
      ) : (
        <p className="text-xs text-muted-foreground">
          {t(files.length ? 'aiArtifact.ai.sentToWithFiles' : 'aiArtifact.ai.sentTo', {
            model: ai ? aiChoiceTarget(ai) : aiStatusLabel(status),
          })}
          {source !== undefined && ` ${t('aiArtifact.metrics.sent')}`}
        </p>
      )}
      {failure && (
        <p role="alert" className="text-sm text-destructive">
          {failure}
        </p>
      )}
    </div>
  );
}
