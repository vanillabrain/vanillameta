import { MicrosoftSourceService } from './microsoft-source.service';

describe('Microsoft document connection', () => {
  const provider = () => ({
    authorizationUrl: jest.fn(() => 'https://login.microsoftonline.com/?state=s'),
    exchange: jest.fn(async () => ({ accessToken: 'token' })),
    item: jest.fn(async () => ({
      id: 'i',
      name: 'doc.txt',
      mimeType: 'text/plain',
      lastModifiedAt: null,
    })),
    text: jest.fn(async () => '# 본문'),
  });
  it('rejects a malformed PKCE verifier', () => {
    expect(() =>
      new MicrosoftSourceService(provider() as never, {} as never).authorization('short'),
    ).toThrow();
  });
  it('exchanges, reads metadata and text without exposing the token', async () => {
    const fake = provider();
    const result = await new MicrosoftSourceService(fake as never, {} as never).preview({
      code: 'c',
      verifier: 'v'.repeat(43),
      itemId: 'i',
    });
    expect(fake.exchange).toHaveBeenCalledWith('c', 'v'.repeat(43));
    expect(fake.item).toHaveBeenCalledWith('token', { itemId: 'i' });
    expect(fake.text).toHaveBeenCalledWith('token', 'i');
    expect(result).toEqual({
      id: 'i',
      name: 'doc.txt',
      mimeType: 'text/plain',
      lastModifiedAt: null,
      markdown: '# 본문',
    });
    expect(JSON.stringify(result)).not.toContain('token');
  });
  it('reads the text of the file that an address leads to', async () => {
    const fake = provider();
    const fileUrl =
      'https://contoso-my.sharepoint.com/personal/adele_contoso_com/Documents/doc.txt';
    await new MicrosoftSourceService(fake as never, {} as never).preview({
      code: 'c',
      verifier: 'v'.repeat(43),
      fileUrl,
    });
    expect(fake.item).toHaveBeenCalledWith('token', { fileUrl });
    expect(fake.text).toHaveBeenCalledWith('token', 'i');
  });
  it('refuses an address that cannot be decoded before it uses the consent', async () => {
    const fake = provider();
    await expect(
      new MicrosoftSourceService(fake as never, {} as never).preview({
        code: 'c',
        verifier: 'v'.repeat(43),
        fileUrl: 'https://contoso-my.sharepoint.com/personal/adele/Documents/%E0%A4%A.txt',
      }),
    ).rejects.toMatchObject({ status: 400 });
    expect(fake.exchange).not.toHaveBeenCalled();
  });
  it('answers 409 when the account already stored the document', async () => {
    const insert = jest.fn();
    const manager = {
      findOne: async () => ({ organizationId: 1 }),
      existsBy: async (_: unknown, where: unknown) => {
        expect(where).toEqual({ ownerId: 7, organizationId: 1, fileId: 'i' });
        return true;
      },
      insert,
    };
    const db = { manager, transaction: (work: (m: unknown) => unknown) => work(manager) };
    await expect(
      new MicrosoftSourceService(provider() as never, db as never).save(
        { id: 7, authVersion: 0 },
        {
          code: 'c',
          verifier: 'v'.repeat(43),
          itemId: 'i',
        },
      ),
    ).rejects.toMatchObject({ status: 409 });
    expect(insert).not.toHaveBeenCalled();
  });
});
