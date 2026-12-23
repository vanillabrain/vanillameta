import { ExecutionContext, HttpException } from '@nestjs/common';
import { EnterpriseOrganization } from '../enterprise/entities/enterprise-organization.entity';
import { AiSettingsAdminGuard } from './ai-settings-admin.guard';

const contextFor = (user: unknown): ExecutionContext =>
  ({ switchToHttp: () => ({ getRequest: () => ({ user }) }) } as unknown as ExecutionContext);

const guardWithRole = (role: string | undefined, organizations = 1) =>
  new AiSettingsAdminGuard({
    getRepository: (entity: unknown) =>
      entity === EnterpriseOrganization
        ? { count: async () => organizations }
        : { findOne: async () => (role === undefined ? null : { userId: 7, role }) },
  } as never);

describe('AiSettingsAdminGuard', () => {
  const admin = { accessKeyData: { id: 7, userId: 'guest' } };
  const previous = process.env.BOOTSTRAP_ADMIN_USER_ID;
  beforeEach(() => {
    process.env.BOOTSTRAP_ADMIN_USER_ID = 'guest';
  });
  afterAll(() => {
    if (previous === undefined) delete process.env.BOOTSTRAP_ADMIN_USER_ID;
    else process.env.BOOTSTRAP_ADMIN_USER_ID = previous;
  });

  it('admits the administrator of the one managed organization', async () => {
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

  it.each([
    ['in the open mode, where anyone may create an organization', '', 1],
    ['when the server still holds several organizations', 'guest', 2],
  ])('refuses an administrator %s', async (_label, bootstrap, organizations) => {
    process.env.BOOTSTRAP_ADMIN_USER_ID = bootstrap;
    const error = await guardWithRole('admin', organizations)
      .canActivate(contextFor(admin))
      .catch(e => e);
    expect(error.getStatus()).toBe(403);
    expect(error.getResponse()).toMatchObject({ code: 'AI_SETTINGS_NEED_MANAGED_ORGANIZATION' });
  });

  it('refuses a request whose account id is not a number', async () => {
    const error = await guardWithRole('admin')
      .canActivate(contextFor({ accessKeyData: { id: '7' } }))
      .catch(e => e);
    expect(error.getStatus()).toBe(403);
  });
});
