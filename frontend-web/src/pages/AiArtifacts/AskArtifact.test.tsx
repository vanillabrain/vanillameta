import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AiStatus } from '@/api/aiStatus';
import AskArtifact from './AskArtifact';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
const status = vi.hoisted(() => ({ value: null as AiStatus | null }));
vi.mock('@/hooks/useAiStatus', () => ({ useAiStatus: () => status.value }));

const refresh = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('@/api/aiStatus', async importOriginal => ({
  ...(await importOriginal<typeof import('@/api/aiStatus')>()),
  refreshAiStatus: refresh,
}));

const sources = vi.hoisted(() => vi.fn(async (): Promise<{ id: number; name: string }[]> => []));
vi.mock('./artifactMetrics', () => ({ metricSources: sources }));

const readImage = vi.hoisted(() => vi.fn());
vi.mock('./files/attachedImage', async importOriginal => ({
  ...(await importOriginal<typeof import('./files/attachedImage')>()),
  readAttachedImage: readImage,
}));

const copy = { failed: 'copy.failed', conflict: 'copy.conflict', stopped: 'copy.stopped', unknown: 'copy.unknown' };
const configured: AiStatus = { configured: true, provider: 'openai', model: 'gpt-test' };
const field = () => screen.getByRole('textbox') as HTMLTextAreaElement;
const send = () => screen.getByRole('button', { name: 'send' });

beforeEach(() => {
  localStorage.clear();
  status.value = configured;
});
afterEach(cleanup);

it('sends on Enter, keeps Shift+Enter as a new line, and clears the text after a saved request', async () => {
  const run = vi.fn(async () => true);
  render(<AskArtifact label="ask" placeholder="p" submit="send" run={run} copy={copy} />);
  fireEvent.change(field(), { target: { value: '표로 만들어 줘' } });
  fireEvent.keyDown(field(), { key: 'Enter', shiftKey: true });
  expect(run).not.toHaveBeenCalled();
  fireEvent.keyDown(field(), { key: 'Enter' });
  await waitFor(() => expect(field().value).toBe(''));
  expect(run).toHaveBeenCalledWith('표로 만들어 줘', expect.any(AbortSignal), undefined, {
    files: undefined,
    metricSource: undefined,
  });
});

it('does not send on the Enter that ends an IME composition', () => {
  const run = vi.fn(async () => true);
  render(<AskArtifact label="ask" placeholder="p" submit="send" run={run} copy={copy} />);
  fireEvent.change(field(), { target: { value: '한글 입력' } });
  fireEvent.keyDown(field(), { key: 'Enter', isComposing: true });
  fireEvent.keyDown(field(), { key: 'Enter', keyCode: 229 });
  expect(run).not.toHaveBeenCalled();
  expect(field().value).toBe('한글 입력');
});

it('says that nothing was saved when the server refused the answer of the model', async () => {
  const message = 'AI 답변이 형식에 맞지 않아 저장하지 않았습니다.';
  const refused = { response: { status: 502, data: { code: 502, data: { error: 'AI_ANSWER_INVALID', message } } } };
  render(<AskArtifact label="ask" placeholder="p" submit="send" run={() => Promise.reject(refused)} copy={copy} />);
  fireEvent.change(screen.getByLabelText('ask'), { target: { value: '문서' } });
  fireEvent.click(screen.getByRole('button', { name: 'send' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(message);
});

it('keeps the text after a failure and says why, from the server when it has a sentence for it', async () => {
  const refused = {
    response: { status: 503, data: { data: { error: 'AI_QUOTA_EXCEEDED', message: '오늘 한도를 모두 썼습니다.' } } },
  };
  render(
    <AskArtifact label="ask" placeholder="p" submit="send" run={vi.fn(async () => Promise.reject(refused))} copy={copy} />,
  );
  fireEvent.change(field(), { target: { value: '다시 해 줘' } });
  fireEvent.click(send());
  expect(await screen.findByRole('alert')).toHaveTextContent('오늘 한도를 모두 썼습니다.');
  expect(field().value).toBe('다시 해 줘');
});

it('shows our own copy for a failure with no sentence of its own, and the unknown copy when the answer never came', async () => {
  const { unmount } = render(
    <AskArtifact
      label="ask"
      placeholder="p"
      submit="send"
      run={vi.fn(async () => Promise.reject({ response: { status: 400, data: null } }))}
      copy={copy}
    />,
  );
  fireEvent.change(field(), { target: { value: 'x' } });
  fireEvent.click(send());
  expect(await screen.findByRole('alert')).toHaveTextContent('copy.failed');
  unmount();
  render(
    <AskArtifact
      label="ask"
      placeholder="p"
      submit="send"
      run={vi.fn(async () => Promise.reject(new Error('network')))}
      copy={copy}
    />,
  );
  fireEvent.change(field(), { target: { value: 'x' } });
  fireEvent.click(send());
  expect(await screen.findByRole('alert')).toHaveTextContent('copy.unknown');
});

it('stops a running request from the stop button and says that the person stopped it', async () => {
  let signal: AbortSignal | undefined;
  const run = vi.fn(
    (_text: string, abort: AbortSignal) =>
      new Promise<boolean>((_resolve, reject) => {
        signal = abort;
        abort.addEventListener('abort', () => reject(new Error('aborted')));
      }),
  );
  render(<AskArtifact label="ask" placeholder="p" submit="send" run={run} copy={copy} />);
  fireEvent.change(field(), { target: { value: '멈춰 줘' } });
  fireEvent.click(send());
  expect(await screen.findByRole('status')).toHaveTextContent('aiArtifact.ai.waiting');
  fireEvent.click(screen.getByRole('button', { name: 'aiArtifact.ai.stop' }));
  expect(signal?.aborted).toBe(true);
  expect(await screen.findByRole('alert')).toHaveTextContent('copy.stopped');
});

it('says the AI is not connected and offers no send when the server says so', () => {
  status.value = { configured: false, provider: null, model: null };
  render(<AskArtifact label="ask" placeholder="p" submit="send" run={vi.fn()} copy={copy} />);
  expect(screen.getByRole('status')).toHaveTextContent('aiArtifact.ai.notConnected');
  expect(field()).toBeDisabled();
  expect(send()).toBeDisabled();
});

it('renders nothing when the AI is not connected and the screen asks for quiet', () => {
  status.value = { configured: false, provider: null, model: null };
  const { container } = render(
    <AskArtifact label="ask" placeholder="p" submit="send" run={vi.fn()} copy={copy} quietWhenOff />,
  );
  expect(container).toBeEmptyDOMElement();
});

it('allows sending while the status is unknown', async () => {
  status.value = null;
  const run = vi.fn(async () => true);
  render(<AskArtifact label="ask" placeholder="p" submit="send" run={run} copy={copy} />);
  fireEvent.change(field(), { target: { value: 'x' } });
  fireEvent.click(send());
  await waitFor(() => expect(run).toHaveBeenCalled());
});

it('sends to the AI a person picked and remembers it, until that AI is gone', async () => {
  const claude = { id: 'default-1', name: null, provider: 'anthropic', model: 'claude-x' };
  const gpt = { id: 'g', name: 'GPT', provider: 'openai', model: 'gpt-x' };
  status.value = { ...configured, choices: [claude, gpt] };
  const run = vi.fn(async () => true);
  const box = () => render(<AskArtifact label="ask" placeholder="p" submit="send" run={run} copy={copy} />);
  const select = () => screen.getByRole('combobox', { name: 'aiArtifact.ai.choose' }) as HTMLSelectElement;
  const first = box();
  expect(select().selectedOptions[0].textContent).toBe('Anthropic · claude-x');
  fireEvent.change(select(), { target: { value: 'g' } });
  fireEvent.change(field(), { target: { value: '표' } });
  fireEvent.click(send());
  await waitFor(() =>
    expect(run).toHaveBeenCalledWith('표', expect.any(AbortSignal), gpt, { files: undefined, metricSource: undefined }),
  );
  first.unmount();
  const second = box();
  expect(select().value).toBe('g');
  second.unmount();
  status.value = { ...configured, choices: [claude, { ...gpt, id: 'other', name: 'Other' }] };
  box();
  expect(select().value).toBe('default-1');
});

it('says why and reads the AIs again when the picked one can no longer be used', async () => {
  refresh.mockClear();
  const gone = {
    response: { status: 400, data: { data: { error: 'AI_MODEL_UNAVAILABLE', message: '다시 골라 주세요.' } } },
  };
  render(<AskArtifact label="ask" placeholder="p" submit="send" run={() => Promise.reject(gone)} copy={copy} />);
  fireEvent.change(field(), { target: { value: '표' } });
  fireEvent.click(send());
  expect(await screen.findByRole('alert')).toHaveTextContent('다시 골라 주세요.');
  await waitFor(() => expect(refresh).toHaveBeenCalled());
  expect(field().value).toBe('표');
});

it('still asks for the remembered AI while the list of AIs could not be read', async () => {
  localStorage.setItem('vanillameta:picked-ai', 'g');
  status.value = null;
  const run = vi.fn(async () => true);
  render(<AskArtifact label="ask" placeholder="p" submit="send" run={run} copy={copy} />);
  fireEvent.change(field(), { target: { value: '표' } });
  fireEvent.click(send());
  await waitFor(() =>
    expect(run).toHaveBeenCalledWith('표', expect.any(AbortSignal), expect.objectContaining({ id: 'g' }), {
      files: undefined,
      metricSource: undefined,
    }),
  );
});

const textFile = (name: string, text: string) => {
  const file = new File([text], name);
  file.arrayBuffer = async () => new TextEncoder().encode(text).buffer as ArrayBuffer;
  return file;
};
const pick = (...files: File[]) =>
  fireEvent.change(document.querySelector('input[type="file"]') as HTMLInputElement, { target: { files } });

it('sends what it read of the attached files, keeps them after a failure and drops them once it is done', async () => {
  const run = vi.fn(async () => false);
  render(<AskArtifact label="ask" placeholder="p" submit="send" run={run} copy={copy} />);
  pick(textFile('메모.txt', '서울 59'), textFile('b.md', 'b'));
  expect(await screen.findByText('메모.txt')).toBeTruthy();
  expect(screen.getByText('aiArtifact.ai.sentToWithFiles')).toBeTruthy();
  fireEvent.click(screen.getAllByRole('button', { name: 'aiArtifact.ai.file.remove' })[1]);
  fireEvent.change(field(), { target: { value: '표로' } });
  fireEvent.click(send());
  await waitFor(() => expect(send().hasAttribute('disabled')).toBe(false));
  expect(run).toHaveBeenCalledWith('표로', expect.any(AbortSignal), undefined, {
    files: [{ name: '메모.txt', text: '서울 59' }],
    metricSource: undefined,
  });
  expect(screen.getByText('메모.txt')).toBeTruthy();
  run.mockResolvedValue(true);
  fireEvent.click(send());
  await waitFor(() => expect(screen.queryByText('메모.txt')).toBeNull());
});

it('says which file it cannot read and attaches the others, up to the limit', async () => {
  render(<AskArtifact label="ask" placeholder="p" submit="send" run={vi.fn()} copy={copy} />);
  pick(textFile('a.hwp', 'x'), textFile('1.txt', '1'), textFile('2.txt', '2'), textFile('3.txt', '3'));
  expect(await screen.findByText('2.txt')).toBeTruthy();
  expect(screen.getByRole('alert').textContent).toBe('aiArtifact.ai.file.countaiArtifact.ai.file.type');
  expect(screen.queryByText('3.txt')).toBeNull();
});

it('sends pictures apart from the words of files, also a pasted one', async () => {
  const image = { id: '0123456789abcdef', name: '시안.png', url: 'data:image/png;base64,AAAA' };
  readImage.mockResolvedValue(image);
  const run = vi.fn(async () => true);
  render(<AskArtifact label="ask" placeholder="p" submit="send" run={run} copy={copy} />);
  fireEvent.paste(field(), { clipboardData: { types: ['Files'], files: [new File(['x'], '시안.png')] } });
  expect(await screen.findByText('시안.png')).toBeTruthy();
  pick(textFile('메모.txt', '서울 59'));
  expect(await screen.findByText('메모.txt')).toBeTruthy();
  fireEvent.change(field(), { target: { value: '이대로' } });
  fireEvent.click(send());
  await waitFor(() =>
    expect(run).toHaveBeenCalledWith('이대로', expect.any(AbortSignal), undefined, {
      files: [{ name: '메모.txt', text: '서울 59' }],
      images: [image],
      metricSource: undefined,
    }),
  );
});

it('takes files dropped on the form', async () => {
  render(<AskArtifact label="ask" placeholder="p" submit="send" run={vi.fn()} copy={copy} />);
  fireEvent.drop(field(), { dataTransfer: { types: ['Files'], files: [textFile('drop.txt', 'd')] } });
  expect(await screen.findByText('drop.txt')).toBeTruthy();
});

it('sends the picked source of company metrics, says what goes with it, and keeps it for the next request', async () => {
  sources.mockResolvedValueOnce([{ id: 3, name: '주문' }]);
  const run = vi.fn(async () => true);
  render(<AskArtifact label="ask" placeholder="p" submit="send" run={run} copy={copy} />);
  const picker = await screen.findByLabelText('aiArtifact.metrics.pick');
  expect(screen.queryByText(/aiArtifact.metrics.sent/)).toBeNull();
  fireEvent.change(picker, { target: { value: '3' } });
  expect(screen.getByText(/aiArtifact.metrics.sent/)).toBeInTheDocument();
  fireEvent.change(field(), { target: { value: '월별 매출' } });
  fireEvent.click(send());
  await waitFor(() => expect(field().value).toBe(''));
  expect(run).toHaveBeenCalledWith('월별 매출', expect.any(AbortSignal), undefined, { files: undefined, metricSource: 3 });
  expect(picker).toHaveValue('3');
});

it('puts a proposed request into the field without sending it, and keeps what was typed', () => {
  const run = vi.fn(async () => true);
  const ask = (proposal?: { text: string }) => (
    <AskArtifact label="ask" placeholder="p" submit="send" run={run} copy={copy} proposal={proposal} />
  );
  const { rerender } = render(ask());
  fireEvent.change(field(), { target: { value: 'Mine' } });
  rerender(ask({ text: 'Fix it' }));
  rerender(ask({ text: 'Fix it' }));
  expect(field().value).toBe('Mine\nFix it');
  expect(field()).toHaveFocus();
  rerender(ask());
  expect(field().value).toBe('Mine');

  fireEvent.change(field(), { target: { value: 'Do not say Fix it again.' } });
  rerender(ask({ text: 'Fix it' }));
  rerender(ask());
  expect(field().value).toBe('Do not say Fix it again.');
  expect(run).not.toHaveBeenCalled();
});
