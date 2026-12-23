import { ExecutionContext, HttpException } from '@nestjs/common';
import { AiSettingsAdminGuard } from './ai-settings-admin.guard';

const contextFor = (user: unknown): ExecutionContext =>
  ({ switchToHttp: () => ({ getRequest: () => ({ user }) }) } as unknown as ExecutionContext);

const guardWithRole = (role: string | undefined) =>
  new AiSettingsAdminGuard({
    getRepository: () => ({
      findOne: async () => (role === undefined ? null : { userId: 7, role }),
    }),
  } as never);

describe('AiSettingsAdminGuard', () => {
  const admin = { accessKeyData: { id: 7, userId: 'guest' } };

  it('admits an organization administrator', async () => {
    await expect(guardWithRole('admin').canActivate(contextFor(admin))).resolves.toBe(true);
  });

  it.each([
    ['an editor', 'editor'],
    ['a contributor', 'contributor'],
    ['a viewer', 'viewer'],
    ['the legacy member, which reads as editor', 'member'],
    ['an account with no organization', undefined],
  ])('refuses %s with 403', async (_label, role) => {
    const error = await guardWithRole(role)
      .canActivate(contextFor(admin))
      .catch(e => e);
    expect(error).toBeInstanceOf(HttpException);
    expect(error.getStatus()).toBe(403);
    expect(error.getResponse()).toMatchObject({ code: 'ROLE_FORBIDDEN' });
  });

  it('refuses a request whose account id is not a number', async () => {
    const error = await guardWithRole('admin')
      .canActivate(contextFor({ accessKeyData: { id: '7' } }))
      .catch(e => e);
    expect(error.getStatus()).toBe(403);
  });
});
