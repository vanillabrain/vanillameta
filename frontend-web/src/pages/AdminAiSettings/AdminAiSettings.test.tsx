import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import AdminAiSettings from './AdminAiSettings';
import * as service from '@/api/aiSettingsService';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
let session = 'guest:1';
vi.mock('@/api/personalLibraryService', () => ({ personalLibrarySessionScope: () => session }));
vi.mock('@/api/aiSettingsService', async importOriginal => ({
  ...(await importOriginal<typeof import('@/api/aiSettingsService')>()),
  fetchAiSettings: vi.fn(),
  saveAiSettings: vi.fn(),
  clearAiSettings: vi.fn(),
  testAiSettings: vi.fn(),
  addAiModel: vi.fn(),
  removeAiModel: vi.fn(),
}));

const empty: service.AiSettingsView = {
  source: 'none',
  readOnly: false,
  environmentInvalid: false,
  configured: false,
  effective: { provider: null, model: null, baseUrl: null, monthlyTokenLimit: null },
  saved: null,
  models: [],
};
const savedClaude: service.AiSettingsView = {
  source: 'settings',
  readOnly: false,
  environmentInvalid: false,
  configured: true,
  effective: { provider: 'anthropic', model: 'claude-test', baseUrl: null, monthlyTokenLimit: 1000 },
  saved: {
    provider: 'anthropic',
    model: 'claude-test',
    baseUrl: null,
    monthlyTokenLimit: 1000,
    apiKeySaved: true,
    usable: true,
    updatedAt: '2026-12-24T00:00:00.000Z',
    updatedBy: 'guest',
  },
  models: [],
};

const refusal = (status: number, data: Record<string, unknown>) =>
  Object.assign(new Error('refused'), {
    response: { status, data: { success: false, code: status, data, correlationId: 'c' } },
  });

const refreshed = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('@/api/aiStatus', () => ({ refreshAiStatus: refreshed }));

const modelInput = () => screen.getByLabelText('adminAi.modelLabel') as HTMLInputElement;
const keyInput = () => screen.getByLabelText('adminAi.keyLabel') as HTMLInputElement;
const limitInput = () => screen.getByLabelText('adminAi.limitLabel') as HTMLInputElement;

describe('AdminAiSettings', () => {
  beforeEach(() => {
    vi.mocked(service.fetchAiSettings).mockReset();
    vi.mocked(service.saveAiSettings).mockReset();
    vi.mocked(service.testAiSettings).mockReset();
  });

  it('shows a non-administrator only the refusal, with no form', async () => {
    vi.mocked(service.fetchAiSettings).mockRejectedValue(refusal(403, { code: 'ROLE_FORBIDDEN' }));
    render(<AdminAiSettings />);
    expect(await screen.findByText('adminAi.forbidden')).toBeTruthy();
    expect(screen.queryByLabelText('adminAi.keyLabel')).toBeNull();
  });

  it('is read-only when the environment configures AI', async () => {
    vi.mocked(service.fetchAiSettings).mockResolvedValue({
      ...empty,
      source: 'env',
      readOnly: true,
      configured: true,
      effective: { provider: 'openai', model: 'gpt-env', baseUrl: null, monthlyTokenLimit: 900 },
    });
    render(<AdminAiSettings />);
    expect(await screen.findByText('adminAi.envReadOnly')).toBeTruthy();
    expect(modelInput().disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'adminAi.save' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('explains an invalid environment configuration instead of offering to save', async () => {
    vi.mocked(service.fetchAiSettings).mockResolvedValue({ ...empty, readOnly: true, environmentInvalid: true });
    render(<AdminAiSettings />);
    expect(await screen.findByText('adminAi.envInvalid')).toBeTruthy();
    expect(screen.queryByText('adminAi.notConfigured')).toBeNull();
    expect((screen.getByRole('button', { name: 'adminAi.save' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('tells an administrator of an open server that the screen is not available there', async () => {
    vi.mocked(service.fetchAiSettings).mockRejectedValue(refusal(403, { code: 'AI_SETTINGS_NEED_MANAGED_ORGANIZATION' }));
    render(<AdminAiSettings />);
    expect(await screen.findByText('adminAi.unmanaged')).toBeTruthy();
    expect(screen.queryByLabelText('adminAi.keyLabel')).toBeNull();
  });

  it('never shows a saved key, and leaves it kept when the key box is empty', async () => {
    vi.mocked(service.fetchAiSettings).mockResolvedValue(savedClaude);
    vi.mocked(service.saveAiSettings).mockResolvedValue(savedClaude);
    render(<AdminAiSettings />);
    await screen.findByText('adminAi.keyKeepHelper');
    expect(keyInput().value).toBe('');
    fireEvent.change(modelInput(), { target: { value: 'claude-next' } });
    fireEvent.click(screen.getByRole('button', { name: 'adminAi.save' }));
    await waitFor(() => expect(service.saveAiSettings).toHaveBeenCalledTimes(1));
    const sent = vi.mocked(service.saveAiSettings).mock.calls[0][0];
    expect(sent).toEqual({
      provider: 'anthropic',
      model: 'claude-next',
      baseUrl: null,
      monthlyTokenLimit: 1000,
    });
    expect(sent).not.toHaveProperty('apiKey');
  });

  it('asks for the key again when the provider changes', async () => {
    vi.mocked(service.fetchAiSettings).mockResolvedValue(savedClaude);
    render(<AdminAiSettings />);
    await screen.findByText('adminAi.keyKeepHelper');
    fireEvent.change(screen.getByLabelText('adminAi.providerLabel'), { target: { value: 'openai' } });
    expect(screen.getByText('adminAi.keyNeededHelper')).toBeTruthy();
  });

  it('shows the server reason for a refused save, not the typed value', async () => {
    vi.mocked(service.fetchAiSettings).mockResolvedValue(empty);
    vi.mocked(service.saveAiSettings).mockRejectedValue(
      refusal(400, { error: 'AI_SETTINGS_INVALID', reason: 'monthly_limit' }),
    );
    render(<AdminAiSettings />);
    await screen.findByText('adminAi.notConfigured');
    fireEvent.change(modelInput(), { target: { value: 'claude-test' } });
    fireEvent.change(keyInput(), { target: { value: 'sk-typed-secret' } });
    fireEvent.change(limitInput(), { target: { value: '0' } });
    fireEvent.click(screen.getByRole('button', { name: 'adminAi.save' }));
    expect(await screen.findByText('adminAi.refusal.monthly_limit')).toBeTruthy();
    expect(document.body.textContent).not.toContain('sk-typed-secret');
  });

  it('forgets a typed key when another account signs in from another tab', async () => {
    session = 'guest:1';
    vi.mocked(service.fetchAiSettings).mockResolvedValue(empty);
    render(<AdminAiSettings />);
    await screen.findByText('adminAi.notConfigured');
    fireEvent.change(keyInput(), { target: { value: 'sk-typed-secret' } });
    session = 'other:2';
    act(() => {
      window.dispatchEvent(new Event('storage'));
    });
    await screen.findByText('adminAi.notConfigured');
    expect(keyInput().value).toBe('');
  });

  it('reports a connection test as a fixed category', async () => {
    vi.mocked(service.fetchAiSettings).mockResolvedValue(empty);
    vi.mocked(service.testAiSettings).mockResolvedValue({ ok: false, category: 'auth' });
    render(<AdminAiSettings />);
    await screen.findByText('adminAi.notConfigured');
    fireEvent.change(modelInput(), { target: { value: 'claude-test' } });
    fireEvent.change(keyInput(), { target: { value: 'sk-typed' } });
    fireEvent.change(limitInput(), { target: { value: '10' } });
    fireEvent.click(screen.getByRole('button', { name: 'adminAi.test' }));
    expect(await screen.findByText('adminAi.testCategory.auth')).toBeTruthy();
  });

  it('adds an AI people can choose, with the key of the default when the provider is the same', async () => {
    const sonnet = { id: 'm1', name: 'Sonnet', provider: 'anthropic', model: 'claude-s', baseUrl: null, usable: true };
    vi.mocked(service.fetchAiSettings).mockResolvedValue(savedClaude);
    vi.mocked(service.addAiModel).mockResolvedValue({ ...savedClaude, models: [sonnet] });
    vi.mocked(service.removeAiModel).mockResolvedValue(savedClaude);
    render(<AdminAiSettings />);
    fireEvent.click(await screen.findByRole('button', { name: 'adminAi.others.add' }));
    const form = within(await screen.findByRole('form', { name: 'adminAi.others.add' }));
    expect(form.queryByText('adminAi.others.keyShared')).toBeNull();
    fireEvent.change(form.getByLabelText('adminAi.providerLabel'), { target: { value: 'anthropic' } });
    expect(form.getByText('adminAi.others.keyShared')).toBeInTheDocument();
    fireEvent.change(form.getByLabelText('adminAi.others.name'), { target: { value: ' Sonnet ' } });
    fireEvent.change(form.getByLabelText('adminAi.modelLabel'), { target: { value: 'claude-s' } });
    fireEvent.click(form.getByRole('button', { name: 'adminAi.others.add' }));
    expect(await screen.findByText('Sonnet', { selector: 'p' })).toBeInTheDocument();
    expect(service.addAiModel).toHaveBeenCalledWith({
      name: 'Sonnet',
      provider: 'anthropic',
      model: 'claude-s',
      baseUrl: null,
      monthlyTokenLimit: 1000,
    });
    expect(refreshed).toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /adminAi.others.remove/ }));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'adminAi.others.remove' }));
    await waitFor(() => expect(service.removeAiModel).toHaveBeenCalledWith('m1'));
    await waitFor(() => expect(screen.queryByText('Sonnet', { selector: 'p' })).toBeNull());
  });
});
