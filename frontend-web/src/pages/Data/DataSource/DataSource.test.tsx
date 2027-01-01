import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import DataSource from './index';
import { LoadingContext } from '@/contexts/LoadingContext';

const mocks = vi.hoisted(() => ({
  types: vi.fn(),
  info: vi.fn(),
  test: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  error: vi.fn(),
  success: vi.fn(),
  removeAll: vi.fn(),
}));
vi.mock('@/api/databaseService', () => ({
  default: {
    selectDatabaseTypeList: mocks.types,
    selectDatabaseInfo: mocks.info,
    testConnection: mocks.test,
    createDatabase: mocks.create,
    updateDatabase: mocks.update,
  },
}));
vi.mock('react-alert', () => ({
  useAlert: () => ({ error: mocks.error, success: mocks.success, removeAll: mocks.removeAll }),
}));

const MYSQL = { id: 1, type: 'mysql', engine: 'mysql2', title: 'MySQL' };
const SQLITE = { id: 2, type: 'sqlite', engine: 'sqlite3', title: 'SQLite' };

afterEach(cleanup);
beforeEach(() => {
  mocks.types.mockReset();
  mocks.info.mockReset();
  mocks.test.mockReset();
  mocks.create.mockReset().mockResolvedValue({ data: { status: 'SUCCESS' } });
  mocks.update.mockReset().mockResolvedValue({ data: { status: 'SUCCESS' } });
  mocks.error.mockReset();
  mocks.success.mockReset();
  mocks.removeAll.mockReset();
  mocks.types.mockResolvedValue({ data: { data: [MYSQL] } });
});

const Address = () => {
  const { pathname, search, hash } = useLocation();
  return <p>{pathname + search + hash}</p>;
};

// react-i18next has no instance in tests, so t() returns the key: the assertions name the key shown.
const renderPage = (entry = '/data/source/create') =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <LoadingContext.Provider value={{ showLoading: vi.fn(), hideLoading: vi.fn() } as any}>
        <MemoryRouter initialEntries={[entry]}>
          <Routes>
            <Route path="/data/source/create" element={<DataSource />} />
            <Route path="/data/source/modify/:sourceId" element={<DataSource />} />
            <Route path="/explore" element={<Address />} />
          </Routes>
        </MemoryRouter>
      </LoadingContext.Provider>
    </QueryClientProvider>,
  );

const submitMysql = async () => {
  renderPage();
  fireEvent.click(await screen.findByText('MySQL'));
  fillAndTest();
};

const fillAndTest = () => {
  const form = document.querySelector('form') as HTMLFormElement;
  for (const [name, value] of [
    ['name', 'beta'],
    ['host', 'db'],
    ['port', '3306'],
    ['user', 'u'],
    ['password', 'p'],
    ['database', 'd'],
  ]) {
    const input = form.elements.namedItem(name) as HTMLInputElement;
    fireEvent.change(input, { target: { name, value } });
    // DatabaseForm reads `event.target.<field>.value`; browsers expose a form's controls by name
    // (even shadowing `form.name`), jsdom does not, so mirror that here.
    Object.defineProperty(form, name, { value: input, configurable: true });
  }
  fireEvent.click(screen.getByRole('button', { name: 'dataSource.testConnect' }));
};

it('tells the user a type this environment refuses is unavailable', async () => {
  mocks.test.mockRejectedValue({ response: { status: 403 } });
  await submitMysql();
  await waitFor(() => expect(mocks.error).toHaveBeenCalledTimes(1));
  expect(mocks.error).toHaveBeenCalledWith('dataSource.typeUnavailable');
  expect(mocks.success).not.toHaveBeenCalled();
});

it('shows the generic connection failure for other request errors', async () => {
  mocks.test.mockRejectedValue(new Error('network down'));
  await submitMysql();
  await waitFor(() => expect(mocks.error).toHaveBeenCalledTimes(1));
  expect(mocks.error).toHaveBeenCalledWith('dataSource.connectFail');
});

it('says so when the server only takes encrypted connections', async () => {
  mocks.test.mockResolvedValue({ data: { status: 'ERROR', code: 'DATABASE_NEEDS_TLS' } });
  await submitMysql();
  await waitFor(() => expect(mocks.error).toHaveBeenCalledWith('dataSource.needsTls'));
});

it('takes the last answer away when a new test starts', async () => {
  let shown: string[] = [];
  for (const kind of [mocks.error, mocks.success]) kind.mockImplementation(text => shown.push(text));
  mocks.removeAll.mockImplementation(() => (shown = []));
  mocks.test.mockResolvedValueOnce({ data: { status: 'ERROR', code: 'DATABASE_NO_TLS' } });
  await submitMysql();
  await waitFor(() => expect(shown).toEqual(['dataSource.noTls']));
  mocks.test.mockResolvedValueOnce({ data: { status: 'SUCCESS' } });
  fillAndTest();
  await waitFor(() => expect(shown).toEqual(['dataSource.connectOk']));
});

it('writes nothing of a connection to the console', async () => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  mocks.test.mockResolvedValue({ data: { status: 'SUCCESS' } });
  await submitMysql();
  await waitFor(() => expect(saveButton().disabled).toBe(false));
  save();
  await waitFor(() => expect(mocks.success).toHaveBeenCalledWith('dataSource.created'));
  expect(log).not.toHaveBeenCalled();
  log.mockRestore();
});

it('explains why a saved source whose type the environment no longer lists cannot be edited', async () => {
  mocks.types.mockResolvedValue({ data: { data: [SQLITE] } });
  mocks.info.mockResolvedValue({
    data: { data: { databaseInfo: { name: 'old', type: 'mysql', engine: 'mysql2', connectionConfig: {} } } },
  });
  renderPage('/data/source/modify/5');
  expect(await screen.findByText('dataSource.typeUnavailable')).toBeTruthy();
  expect(screen.queryByText('dataSource.selectType')).toBeNull();
});

it('goes on from the edit page of a file source to replacing its file', async () => {
  mocks.info.mockResolvedValue({
    data: { data: { databaseInfo: { name: '매출', type: 'file', engine: 'duckdb', connectionConfig: {} } } },
  });
  renderPage('/data/source/modify/5');
  expect(await screen.findByText('/explore?sourceId=5#file-versions')).toBeTruthy();
});

it('says who decides which databases can be connected, only while none can', async () => {
  mocks.types.mockResolvedValue({ data: { data: [SQLITE] } });
  renderPage();
  expect(await screen.findByText('dataSource.onlyFiles')).toBeTruthy();
  expect(screen.getByRole('link', { name: 'dataSource.uploadFile' }).getAttribute('href')).toBe('/data/file');
  fireEvent.click(screen.getByText('SQLite'));
  expect(screen.getByText('dataSource.managedFile')).toBeTruthy();
  cleanup();

  mocks.types.mockResolvedValue({ data: { data: [SQLITE, MYSQL] } });
  renderPage();
  await screen.findByText('MySQL');
  expect(screen.queryByText('dataSource.onlyFiles')).toBeNull();
  expect(screen.getByRole('link', { name: 'dataSource.uploadFile' })).toBeTruthy();
});

// The form is chosen by the saved `type`, so a listed row with the same engine does not make it editable.
it('still explains it when another listed type shares the saved source engine', async () => {
  mocks.types.mockResolvedValue({ data: { data: [MYSQL] } });
  mocks.info.mockResolvedValue({
    data: { data: { databaseInfo: { name: 'old', type: 'maria', engine: 'mysql2', connectionConfig: {} } } },
  });
  renderPage('/data/source/modify/6');
  expect(await screen.findByText('dataSource.typeUnavailable')).toBeTruthy();
  expect(screen.queryByText('dataSource.selectType')).toBeNull();
});

const saveButton = () => screen.getByRole('button', { name: 'common.save' }) as HTMLButtonElement;
const encryption = () => screen.getByLabelText(/dataSource.tls/) as HTMLSelectElement;
/** Presses save, and the button of the question that follows. */
const save = () => {
  fireEvent.click(saveButton());
  mocks.success.mock.calls.find(([text]) => text === 'dataSource.saveConfirm')[1].actions[0].onClick();
};

it('starts encrypted, says when the server has no TLS, and saves the choice that was tested', async () => {
  mocks.test.mockResolvedValueOnce({ data: { status: 'ERROR', code: 'DATABASE_NO_TLS' } });
  await submitMysql();
  await waitFor(() => expect(mocks.error).toHaveBeenCalledWith('dataSource.noTls'));
  expect(mocks.test.mock.calls[0][0].connectionConfig).toMatchObject({ ssl: 'no-verify' });
  expect(saveButton().disabled).toBe(true);

  mocks.test.mockResolvedValue({ data: { status: 'SUCCESS' } });
  fireEvent.change(encryption(), { target: { value: 'off' } });
  fillAndTest();
  await waitFor(() => expect(saveButton().disabled).toBe(false));
  // Another choice has to be tested first.
  fireEvent.change(encryption(), { target: { value: 'on' } });
  expect(saveButton().disabled).toBe(true);
  fireEvent.change(encryption(), { target: { value: 'off' } });
  fillAndTest();
  await waitFor(() => expect(saveButton().disabled).toBe(false));
  save();
  expect(mocks.create.mock.calls[0][0].connectionConfig).toEqual({
    host: 'db',
    port: 3306,
    user: 'u',
    password: 'p',
    database: 'd',
    ssl: false,
  });
});

it('keeps the encryption of a saved source when only the password is typed again', async () => {
  mocks.info.mockResolvedValue({
    data: {
      data: {
        databaseInfo: {
          name: 'old',
          type: 'mysql',
          engine: 'mysql2',
          connectionConfig: { host: 'h', port: 1, user: 'u', database: 'd', ssl: false },
        },
      },
    },
  });
  mocks.test.mockResolvedValue({ data: { status: 'SUCCESS' } });
  renderPage('/data/source/modify/7');
  expect(((await screen.findByLabelText(/dataSource.tls/)) as HTMLSelectElement).value).toBe('off');
  fillAndTest();
  await waitFor(() => expect(saveButton().disabled).toBe(false));
  save();
  expect(mocks.update.mock.calls[0][1].connectionConfig).toMatchObject({ ssl: false, password: 'p' });
});
