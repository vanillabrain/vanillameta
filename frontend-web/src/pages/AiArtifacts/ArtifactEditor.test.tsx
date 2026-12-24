import React from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import ArtifactEditor from './ArtifactEditor';
import { Draft } from './artifactDraft';
import { dropDraft, keepDraft, keptDraft, lastSave, startSave } from './keptDrafts';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const key = 'session|new:document';
const text = (value: string): Draft => ({ kind: 'document', text: value });
// React pauses a transition for a render this slow, which lets an answer in before the effects run.
function Slow({ then }: { then: () => void }) {
  const from = performance.now();
  while (performance.now() - from < 10);
  then();
  return <Rest />;
}
const Rest = () => <i />;
let root: ReturnType<typeof createRoot>;
let host: HTMLElement;
const open = (then: () => void) => {
  const onDone = vi.fn();
  React.startTransition(() =>
    root.render(
      <MemoryRouter>
        <ArtifactEditor kind="document" keepAs={key} onSave={vi.fn()} onDone={onDone} onCancel={vi.fn()} />
        <Slow then={then} />
      </MemoryRouter>,
    ),
  );
  return onDone;
};

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', false);
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  keepDraft(key, { title: 'Plan', draft: text('x'), start: { title: '', draft: text('') } });
});
afterEach(() => {
  root.unmount();
  host.remove();
  dropDraft(key);
  vi.unstubAllGlobals();
});

it('leaves, and keeps nothing, when the earlier save finishes while the editor is still being drawn', async () => {
  let finish: (id: string) => void = () => undefined;
  void startSave(key, new Promise<string>(resolve => (finish = resolve)));
  const onDone = open(() => finish('made'));

  await vi.waitFor(() => expect(onDone).toHaveBeenCalledWith('made'));
  expect(keptDraft(key)).toBeUndefined();
});

it('tells of a save that failed while no editor was open, and gives the text back', async () => {
  await startSave(key, Promise.reject(new Error('timeout'))).catch(() => undefined);
  open(() => undefined);

  await vi.waitFor(() => expect(host.querySelector('[role=alert]')?.textContent).toBe('aiArtifact.edit.unconfirmed'));
  expect(host.querySelector('fieldset')?.disabled).toBe(false);
  expect(host.querySelector('textarea')?.value).toBe('x');
});

it('leaves a running save of unchanged text for the next editor to follow', async () => {
  dropDraft(key);
  let finish: (id: string) => void = () => undefined;
  const run = startSave(key, new Promise<string>(resolve => (finish = resolve)));
  open(() => undefined);
  await vi.waitFor(() => expect(host.querySelector('fieldset')?.disabled).toBe(true));
  root.unmount();

  expect(lastSave(key)).toBe(run);
  finish('made');
  await run;
  expect(lastSave(key)).toBeUndefined();
});
