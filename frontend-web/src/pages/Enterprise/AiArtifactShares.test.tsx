import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import AiArtifactShares from './AiArtifactShares';
import { aiArtifactService } from '@/api/aiArtifactService';

vi.mock('@/api/aiArtifactService', () => ({
  aiArtifactService: { adminShares: vi.fn(), revoke: vi.fn(), adminLinks: vi.fn(), revokeLink: vi.fn() },
}));

const artifactId = '33333333-3333-4333-8333-333333333333';
const linkRow = (title: string, status: 'active' | 'expired' | 'suspended', expiresAt: string | null) => ({
  artifactId: title === 'Alpha briefing' ? artifactId : '66666666-6666-4666-8666-666666666666',
  title,
  ownerName: 'owner',
  createdAt: '2026-12-08T00:00:00.000Z',
  expiresAt,
  status,
});

const row = (recipientId: number, recipientName: string, status: 'active' | 'suspended' = 'active') => ({
  artifactId: '33333333-3333-4333-8333-333333333333',
  title: 'Alpha briefing',
  ownerName: 'owner',
  recipientId,
  recipientName,
  createdAt: '2026-12-08T00:00:00.000Z',
  status,
});
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

beforeEach(() => vi.resetAllMocks());
afterEach(cleanup);

it('reads nothing until the administrator opens it', () => {
  render(<AiArtifactShares />);

  expect(aiArtifactService.adminShares).not.toHaveBeenCalled();
});

it('lists the shares, loads more, and revokes one', async () => {
  vi.mocked(aiArtifactService.adminShares)
    .mockResolvedValueOnce({ items: [row(5, 'mate')], nextOffset: 100 })
    .mockResolvedValueOnce({ items: [row(6, 'peer', 'suspended')], nextOffset: null });
  vi.mocked(aiArtifactService.revoke).mockResolvedValue(undefined);
  render(<AiArtifactShares />);

  click('AI 아티팩트 공유 열기');
  await screen.findByRole('button', { name: 'Alpha briefing · mate 회수' });
  click('공유 더 보기');
  await screen.findByRole('button', { name: 'Alpha briefing · peer 회수' });
  expect(aiArtifactService.adminShares).toHaveBeenLastCalledWith(100);
  expect(screen.getByText('중지됨')).toBeTruthy();

  click('Alpha briefing · mate 회수');

  await waitFor(() => expect(screen.queryByRole('button', { name: 'Alpha briefing · mate 회수' })).toBeNull());
  expect(aiArtifactService.revoke).toHaveBeenCalledWith(row(5, 'mate').artifactId, 5);
  expect(screen.getByRole('button', { name: 'Alpha briefing · peer 회수' })).toBeTruthy();
});

it('keeps the row and says so when revocation fails', async () => {
  vi.mocked(aiArtifactService.adminShares).mockResolvedValue({ items: [row(5, 'mate')], nextOffset: null });
  vi.mocked(aiArtifactService.revoke).mockRejectedValue(new Error('500'));
  render(<AiArtifactShares />);

  click('AI 아티팩트 공유 열기');
  fireEvent.click(await screen.findByRole('button', { name: 'Alpha briefing · mate 회수' }));

  await screen.findByRole('alert');
  expect(screen.getByRole('button', { name: 'Alpha briefing · mate 회수' })).toBeTruthy();
});

it('lists the links outside the company only when opened, and revokes one', async () => {
  vi.mocked(aiArtifactService.adminLinks).mockResolvedValue({
    items: [linkRow('Alpha briefing', 'active', null), linkRow('Beta notes', 'expired', '2026-12-20T00:00:00.000Z')],
    nextOffset: null,
  });
  vi.mocked(aiArtifactService.revokeLink).mockResolvedValue(undefined);
  render(<AiArtifactShares />);

  expect(aiArtifactService.adminLinks).not.toHaveBeenCalled();
  click('AI 아티팩트 회사 밖 링크 열기');
  await screen.findByRole('button', { name: 'Alpha briefing · 회사 밖 링크 회수' });
  expect(screen.getByText('만료 없음')).toBeTruthy();
  expect(screen.getByText('만료됨')).toBeTruthy();

  click('Alpha briefing · 회사 밖 링크 회수');

  await waitFor(() => expect(screen.queryByRole('button', { name: 'Alpha briefing · 회사 밖 링크 회수' })).toBeNull());
  expect(aiArtifactService.revokeLink).toHaveBeenCalledWith(artifactId);
  expect(screen.getByRole('button', { name: 'Beta notes · 회사 밖 링크 회수' })).toBeTruthy();
});

it('keeps a link row and says so when its revocation fails', async () => {
  vi.mocked(aiArtifactService.adminLinks).mockResolvedValue({
    items: [linkRow('Alpha briefing', 'suspended', null)],
    nextOffset: null,
  });
  vi.mocked(aiArtifactService.revokeLink).mockRejectedValue(new Error('500'));
  render(<AiArtifactShares />);

  click('AI 아티팩트 회사 밖 링크 열기');
  fireEvent.click(await screen.findByRole('button', { name: 'Alpha briefing · 회사 밖 링크 회수' }));

  expect((await screen.findByRole('alert')).textContent).toBe('회수하지 못했습니다. 다시 시도해 주세요.');
  expect(screen.getByRole('button', { name: 'Alpha briefing · 회사 밖 링크 회수' })).toBeTruthy();
});

it('does not start a second read when reopened before the first one answered', () => {
  vi.mocked(aiArtifactService.adminShares).mockReturnValue(new Promise(() => undefined));
  render(<AiArtifactShares />);

  click('AI 아티팩트 공유 열기');
  click('AI 아티팩트 공유 접기');
  click('AI 아티팩트 공유 열기');

  expect(aiArtifactService.adminShares).toHaveBeenCalledTimes(1);
});
