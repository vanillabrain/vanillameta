import React, { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { AiChoice, aiChoiceTarget, aiStatusLabel, refreshAiStatus } from '@/api/aiStatus';
import { notifyAiUsageChanged } from '@/api/usageService';
import { useAiStatus } from '@/hooks/useAiStatus';
import { AskFailure, askFailure } from './askOutcome';

const PICKED_AI = 'vanillameta:picked-ai';

type Props = {
  label: string;
  placeholder: string;
  submit: string;
  /** Sends the text. Resolves true when the request is done (the text is then cleared); false keeps the text. A throw keeps it too and shows why. */
  run: (instruction: string, signal: AbortSignal, ai?: AiChoice) => Promise<boolean>;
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
  hold,
  writing,
  className,
}: Props) {
  const { t } = useTranslation();
  const status = useAiStatus();
  const id = useId();
  const [text, setText] = useState('');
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

  const send = async () => {
    const instruction = text.trim();
    if (!instruction || busy || off || hold) return;
    const current = new AbortController();
    controller.current = current;
    setBusy(true);
    setSeconds(0);
    setFailure(null);
    let done = false;
    try {
      // While the AIs are unknown the remembered one is still asked for; the server refuses it if it is gone.
      const target = ai ?? (picked ? { id: picked, name: null, provider: null, model: null } : undefined);
      done = await run(instruction, current.signal, target);
      if (done) setText('');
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
    <div className={cn('flex min-w-0 flex-col gap-2', className)}>
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      <Textarea
        id={id}
        value={text}
        onChange={event => setText(event.target.value)}
        onKeyDown={onKeyDown}
        placeholder={placeholder}
        rows={2}
        maxLength={4000}
        disabled={off}
        className="min-h-16 w-full min-w-0 bg-background"
      />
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
        <Button type="button" disabled={busy || off || hold || !text.trim()} onClick={() => void send()}>
          {submit}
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
          {t('aiArtifact.ai.sentTo', { model: ai ? aiChoiceTarget(ai) : aiStatusLabel(status) })}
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
