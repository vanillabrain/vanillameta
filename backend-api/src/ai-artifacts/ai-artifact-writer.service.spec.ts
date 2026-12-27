// ESM-only packages that Jest cannot load; the writer's own logic is what is under test.
jest.mock('ai', () => ({
  generateText: jest.fn(),
  Output: { json: jest.fn() },
  APICallError: class {},
  NoObjectGeneratedError: class {},
}));
jest.mock('@ai-sdk/anthropic', () => ({ createAnthropic: jest.fn() }));
jest.mock('@ai-sdk/openai', () => ({ createOpenAI: jest.fn() }));
jest.mock('@ai-sdk/openai-compatible', () => ({ createOpenAICompatible: jest.fn() }));

import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { EnterpriseMembership } from '../enterprise/entities/enterprise-membership.entity';
import { User } from '../user/entities/user.entity';
import { REPORT_COMMENT_ENTITIES } from '../reports/report-comment.entity';
import { LlmGateway } from '../ai/llm-gateway.service';
import { AiArtifactLink } from './ai-artifact-link.entity';
import { AiArtifactShare } from './ai-artifact-share.entity';
import { AiArtifactVersion } from './ai-artifact-version.entity';
import { AiArtifact } from './ai-artifact.entity';
import { AiArtifactWriterService } from './ai-artifact-writer.service';
import { AiArtifactsService } from './ai-artifacts.service';

const ENV_KEYS = ['AI_PROVIDER', 'AI_API_KEY', 'AI_API_BASE_URL', 'AI_MODEL'] as const;
const owner = { actorId: 1, epoch: 0 };
const other = { actorId: 2, epoch: 0 };
const PAGE = '<h1>설문 결과</h1>';
const answerOf = (kind: string, title: string, body: string) =>
  `kind: ${kind}\ntitle: ${title}\n---\n${body}`;

async function failureOf(promise: Promise<unknown>): Promise<any> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected the call to fail');
}

describe('AI artifact writer', () => {
  let db: DataSource;
  let artifacts: AiArtifactsService;
  let generate: jest.Mock;
  let writer: AiArtifactWriterService;
  const saved = Object.fromEntries(ENV_KEYS.map(key => [key, process.env[key]]));

  beforeAll(async () => {
    db = await new DataSource({
      type: 'sqlite',
      database: ':memory:',
      entities: [
        AiArtifact,
        AiArtifactLink,
        AiArtifactShare,
        AiArtifactVersion,
        User,
        EnterpriseMembership,
        ...REPORT_COMMENT_ENTITIES,
      ],
      synchronize: true,
    }).initialize();
    artifacts = new AiArtifactsService(db.getRepository(AiArtifact));
  });
  afterAll(async () => {
    await db.destroy();
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });
  beforeEach(async () => {
    process.env.AI_PROVIDER = 'openai';
    process.env.AI_API_KEY = 'test-key-not-real';
    for (const table of [AiArtifactVersion, AiArtifact, EnterpriseMembership, User]) {
      await db.getRepository(table).clear();
    }
    await db.getRepository(User).save([
      {
        id: 1,
        userId: 'owner',
        email: 'owner@x.test',
        password: 'x',
        active: true,
        authVersion: 0,
      },
      {
        id: 2,
        userId: 'other',
        email: 'other@x.test',
        password: 'x',
        active: true,
        authVersion: 0,
      },
    ]);
    generate = jest.fn();
    writer = new AiArtifactWriterService(artifacts, { generate } as unknown as LlmGateway, db);
  });

  const answer = (text: string) => generate.mockResolvedValue(text);
  const rowsOf = () => db.getRepository(AiArtifact).find();

  it('creates the artifact the answer describes, for the signed-in owner', async () => {
    answer(answerOf('html', '설문 결과', PAGE));
    const created = await writer.create(owner, '설문 결과를 탭으로 보여 줘');
    expect(created).toMatchObject({ kind: 'html', title: '설문 결과', revision: 1 });
    expect(await artifacts.get(owner, created.id)).toMatchObject({ content: { html: PAGE } });
    const call = generate.mock.calls[0][0];
    expect(call).toMatchObject({
      caller: { userId: 1, epoch: 0, feature: 'artifact-create' },
      maxOutputTokens: 16_000,
      defaultTimeoutMs: 180_000,
    });
    expect(call.prompt).toContain('설문 결과를 탭으로 보여 줘');
  });

  it('saves nothing when the person lost the right to write while the model answered', async () => {
    const members = db.getRepository(EnterpriseMembership);
    await members.save({ userId: 1, organizationId: 1, role: 'editor' } as never);
    generate.mockImplementation(async () => {
      await members.update({ userId: 1 }, { role: 'viewer' } as never);
      return answerOf('html', '설문', PAGE);
    });
    await expect(writer.create(owner, '설문')).rejects.toBeInstanceOf(ForbiddenException);
    expect(await rowsOf()).toHaveLength(0);
  });

  it('shows the model the title exactly as it is', async () => {
    answer(answerOf('html', '"Q1" 결과', PAGE));
    const created = await writer.create(owner, '결과');
    await writer.edit(owner, created.id, 1, '배경을 파랗게');
    expect(generate.mock.calls[1][0].prompt).toContain('\ntitle: "Q1" 결과\n');
  });

  it('keeps a document as Markdown and a sheet as its rows', async () => {
    answer(answerOf('sheet', '표', '{"columns":["a"],"rows":[["x"],[1]]}'));
    const sheet = await writer.create(owner, '표로 만들어 줘');
    expect(await artifacts.get(owner, sheet.id)).toMatchObject({
      content: { columns: ['a'], rows: [['x'], [1]] },
    });
  });

  it.each([
    ['no header', 'just a page'],
    ['a kind it does not know', answerOf('pdf', 'x', PAGE)],
    ['a sheet that is not JSON', answerOf('sheet', 'x', 'not json')],
    [
      'a sheet whose rows do not match the columns',
      answerOf('sheet', 'x', '{"columns":["a","b"],"rows":[["only"]]}'),
    ],
    ['an empty title', answerOf('html', '   ', PAGE)],
  ])('saves nothing for an answer with %s', async (_name, text) => {
    answer(text);
    const failure = await failureOf(writer.create(owner, '페이지'));
    expect(failure.getStatus()).toBe(502);
    expect(failure.getResponse()).toMatchObject({ error: 'AI_ANSWER_INVALID' });
    expect(await rowsOf()).toHaveLength(0);
  });

  it('saves nothing for a truncated answer', async () => {
    generate.mockRejectedValue(new Error('LLM_OUTPUT_TRUNCATED'));
    await expect(writer.create(owner, '긴 문서')).rejects.toThrow('LLM_OUTPUT_TRUNCATED');
    expect(await rowsOf()).toHaveLength(0);
  });

  it('refuses an edit whose current content cannot fit the answer, before any model call', async () => {
    answer(answerOf('html', '큰 페이지', `<p>${'가'.repeat(70_000)}</p>`));
    const page = await writer.create(owner, '큰 페이지');
    const failure = await failureOf(writer.edit(owner, page.id, 1, '조금 고쳐 줘'));
    expect(failure.getStatus()).toBe(400);
    expect(failure.getResponse()).toMatchObject({ error: 'AI_INPUT_TOO_LARGE' });
    expect(generate).toHaveBeenCalledTimes(1);
  });

  it('refuses an empty or oversized instruction before any model call', async () => {
    await expect(writer.create(owner, '   ')).rejects.toMatchObject({ status: 400 });
    await expect(writer.create(owner, 'x'.repeat(4001))).rejects.toMatchObject({ status: 400 });
    expect(generate).not.toHaveBeenCalled();
  });

  it('answers 503 AI_NOT_CONFIGURED without calling the model', async () => {
    delete process.env.AI_API_KEY;
    const failure = await failureOf(writer.create(owner, '페이지'));
    expect(failure.getStatus()).toBe(503);
    expect(failure.getResponse()).toMatchObject({ error: 'AI_NOT_CONFIGURED' });
    expect(generate).not.toHaveBeenCalled();
    process.env.AI_API_KEY = 'test-key-not-real';
  });

  it('edits to a new revision and keeps the earlier one for undo', async () => {
    answer(answerOf('html', '설문', PAGE));
    const page = await writer.create(owner, '페이지');
    answer(answerOf('html', '설문', '<h1>파란 페이지</h1>'));
    const edited = await writer.edit(owner, page.id, 1, '파랗게 해 줘');
    expect(edited).toMatchObject({ kind: 'html', title: '설문', revision: 2 });
    expect(generate.mock.calls[1][0]).toMatchObject({ caller: { feature: 'artifact-edit' } });
    expect(generate.mock.calls[1][0].prompt).toContain(PAGE);
    expect(await artifacts.get(owner, page.id)).toMatchObject({
      content: { html: '<h1>파란 페이지</h1>' },
    });
    const earlier = await db
      .getRepository(AiArtifactVersion)
      .findOneBy({ artifactId: page.id, revision: 1 });
    expect(earlier?.content).toEqual({ html: PAGE });
  });

  const swap = (find: string, replace: string) =>
    answerOf(
      'html',
      '설문',
      `<<<<<<< FIND\n${find}\n======= REPLACE WITH\n${replace}\n>>>>>>> END`,
    );

  it('makes the changes of a short answer in the current page, with one model call', async () => {
    answer(answerOf('html', '설문', PAGE));
    const page = await writer.create(owner, '페이지');
    answer(swap('설문 결과', '설문 요약'));
    await expect(writer.edit(owner, page.id, 1, '제목을 바꿔 줘')).resolves.toMatchObject({
      revision: 2,
    });
    expect(await artifacts.get(owner, page.id)).toMatchObject({
      content: { html: PAGE.replace('결과', '요약') },
    });
    expect(generate).toHaveBeenCalledTimes(2);
  });

  it('asks the same AI once more for the whole when the changes do not fit, and then gives up', async () => {
    answer(answerOf('html', '설문', PAGE));
    const page = await writer.create(owner, '페이지');
    generate.mockResolvedValueOnce(swap('없는 글', 'x'));
    answer(answerOf('html', '설문', '<h1>요약</h1>'));
    await writer.edit(owner, page.id, 1, '바꿔 줘', undefined, 'picked');
    const [, first, second] = generate.mock.calls.map(([request]) => request);
    expect(second.modelId).toBe('picked');
    expect(second.prompt).toBe(
      `${first.prompt}\nAnswer with the whole changed artifact, without change blocks.`,
    );
    expect(await artifacts.get(owner, page.id)).toMatchObject({
      revision: 2,
      content: { html: '<h1>요약</h1>' },
    });

    answer(swap('없는 글', 'x'));
    const failure = await failureOf(writer.edit(owner, page.id, 2, '바꿔 줘'));
    expect(failure.getResponse()).toMatchObject({ error: 'AI_ANSWER_INVALID' });
    expect(generate).toHaveBeenCalledTimes(5);
    expect(await artifacts.get(owner, page.id)).toMatchObject({ revision: 2 });
  });

  it('answers 409 before any model call when the revision is not the current one', async () => {
    answer(answerOf('html', '설문', PAGE));
    const page = await writer.create(owner, '페이지');
    const failure = await failureOf(writer.edit(owner, page.id, 7, '바꿔 줘'));
    expect(failure).toBeInstanceOf(ConflictException);
    expect(generate).toHaveBeenCalledTimes(1);
  });

  it('answers 409 when the artifact changed during the call, and keeps the other change', async () => {
    answer(answerOf('html', '설문', PAGE));
    const page = await writer.create(owner, '페이지');
    generate.mockImplementationOnce(async () => {
      await artifacts.update(owner, {
        id: page.id,
        expectedRevision: 1,
        content: { html: '<p>직접 수정</p>' },
      });
      return answerOf('html', '설문', '<p>AI 수정</p>');
    });
    await expect(writer.edit(owner, page.id, 1, '고쳐 줘')).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(await artifacts.get(owner, page.id)).toMatchObject({
      revision: 2,
      content: { html: '<p>직접 수정</p>' },
    });
  });

  it('keeps the kind: an answer of another kind saves nothing', async () => {
    answer(answerOf('html', '설문', PAGE));
    const page = await writer.create(owner, '페이지');
    answer(answerOf('document', '설문', '# 다른 종류'));
    const failure = await failureOf(writer.edit(owner, page.id, 1, '문서로 바꿔 줘'));
    expect(failure.getResponse()).toMatchObject({ error: 'AI_ANSWER_INVALID' });
    expect(await artifacts.get(owner, page.id)).toMatchObject({ revision: 1 });
  });

  it('answers 404 and calls no model for an artifact that is not the signed-in owner’s', async () => {
    answer(answerOf('html', '설문', PAGE));
    const page = await writer.create(owner, '페이지');
    const failure = await failureOf(writer.edit(other, page.id, 1, '바꿔 줘'));
    expect(failure).toBeInstanceOf(NotFoundException);
    expect(generate).toHaveBeenCalledTimes(1);
  });

  it('saves nothing when the account was deactivated during the call', async () => {
    generate.mockImplementationOnce(async () => {
      await db.getRepository(User).update({ id: 1 }, { active: false });
      return answerOf('html', '설문', PAGE);
    });
    await expect(writer.create(owner, '페이지')).rejects.toBeInstanceOf(ForbiddenException);
    expect(await rowsOf()).toHaveLength(0);
    await db.getRepository(User).update({ id: 1 }, { active: true });
  });

  it('saves nothing when the account signed out everywhere during the call', async () => {
    generate.mockImplementationOnce(async () => {
      await db.getRepository(User).update({ id: 1 }, { authVersion: 1 });
      return answerOf('html', '설문', PAGE);
    });
    await expect(writer.create(owner, '페이지')).rejects.toBeInstanceOf(ForbiddenException);
    expect(await rowsOf()).toHaveLength(0);
    await db.getRepository(User).update({ id: 1 }, { authVersion: 0 });
  });

  it('shows the answer while it is written, and asks nobody to listen when nobody does', async () => {
    generate.mockImplementation(async ({ onText }) => {
      const whole = answerOf('html', '설문', PAGE);
      onText?.(whole.slice(0, 30));
      onText?.(whole.slice(30));
      return whole;
    });
    const events: Array<{ type: string; text?: string }> = [];
    await writer.create(owner, '설문', { onDraft: event => events.push(event) });
    expect(events[0]).toEqual({ type: 'draft', kind: 'html', title: '설문' });
    expect(events.map(event => event.text ?? '').join('')).toBe(PAGE);
    await writer.create(owner, '설문');
    expect(generate.mock.calls[1][0].onText).toBeUndefined();
  });

  it('saves nothing when the client went away during the call', async () => {
    const controller = new AbortController();
    generate.mockImplementationOnce(async () => {
      controller.abort();
      return answerOf('html', '설문', PAGE);
    });
    await expect(writer.create(owner, '페이지', { signal: controller.signal })).rejects.toThrow(
      'LLM_REQUEST_ABORTED',
    );
    expect(await rowsOf()).toHaveLength(0);
  });

  describe('edit rights', () => {
    const contributor = { actorId: 3, epoch: 0 };
    let page: string;
    const shareTo = (permission: 'view' | 'edit') =>
      db.getRepository(AiArtifactShare).save({
        artifactId: page,
        recipientId: contributor.actorId,
        ownerAuthVersion: 0,
        recipientAuthVersion: 0,
        createdAt: new Date().toISOString(),
        permission,
      });
    const grade = (role: 'editor' | 'contributor' | 'viewer') =>
      db.getRepository(EnterpriseMembership).save({
        userId: contributor.actorId,
        organizationId: 1,
        role,
        team: 'sales',
      } as never);

    beforeEach(async () => {
      await db.getRepository(User).save({
        id: 3,
        userId: 'contributor',
        email: 'contributor@x.test',
        password: 'x',
        active: true,
        authVersion: 0,
      });
      await db.getRepository(EnterpriseMembership).save([
        { userId: owner.actorId, organizationId: 1, role: 'editor', team: 'sales' },
        { userId: other.actorId, organizationId: 1, role: 'editor', team: 'sales' },
      ] as never);
      page = (
        await artifacts.create({ actorId: owner.actorId }, 1, {
          kind: 'html',
          title: '설문',
          content: { html: PAGE },
        })
      ).id;
    });

    it('saves the AI answer of a recipient with edit rights as their own revision', async () => {
      await grade('contributor');
      await shareTo('edit');
      answer(answerOf('html', '설문', '<p>고침</p>'));

      await expect(writer.edit(contributor, page, 1, '고쳐 줘')).resolves.toMatchObject({
        revision: 2,
      });
      expect(await db.getRepository(AiArtifact).findOneByOrFail({ id: page })).toMatchObject({
        updatedBy: contributor.actorId,
        content: { html: '<p>고침</p>' },
      });
      expect(
        await db
          .getRepository(AiArtifactVersion)
          .findOneByOrFail({ artifactId: page, revision: 1 }),
      ).toMatchObject({ savedBy: owner.actorId });
    });

    it('saves what a recipient with edit rights typed, and refuses it once their grade is viewer', async () => {
      await grade('contributor');
      await shareTo('edit');
      const typed = (expectedRevision: number) =>
        writer.save(contributor, { id: page, expectedRevision, title: '새 제목' });
      await expect(typed(1)).resolves.toMatchObject({ revision: 2, title: '새 제목' });

      await grade('viewer');
      await expect(typed(2)).rejects.toBeInstanceOf(ForbiddenException);
      expect(await db.getRepository(AiArtifact).findOneByOrFail({ id: page })).toMatchObject({
        revision: 2,
      });
    });

    it('restores and deletes for an owner, and refuses both once their grade is viewer', async () => {
      const own = { userId: owner.actorId };
      const members = db.getRepository(EnterpriseMembership);
      await writer.save(owner, { id: page, expectedRevision: 1, title: '새 제목' });
      await members.update(own, { role: 'viewer' });
      const restore = () => writer.restore(owner, { id: page, revision: 1, expectedRevision: 2 });
      const remove = () => writer.delete(owner, { id: page, expectedRevision: 3 });
      await expect(restore()).rejects.toBeInstanceOf(ForbiddenException);
      await expect(remove()).rejects.toBeInstanceOf(ForbiddenException);

      await members.update(own, { role: 'editor' });
      await expect(restore()).resolves.toMatchObject({ revision: 3, title: '설문' });
      await expect(remove()).resolves.toMatchObject({ deleted: true });
    });

    it('sends the picked AI and the earlier requests of the visit along with the new one', async () => {
      await grade('contributor');
      await shareTo('edit');
      generate.mockResolvedValueOnce(answerOf('html', '설문', '<p>고침</p>'));
      await writer.edit(contributor, page, 1, '더 진하게', undefined, 'picked', ['파랗게 해 줘']);
      const [request] = generate.mock.calls[0];
      expect(request.modelId).toBe('picked');
      expect(request.prompt).toContain('<earlier_requests>\n- 파랗게 해 줘\n</earlier_requests>');
      expect(request.prompt).toContain('<request>\n더 진하게\n</request>');
      const tooMany = writer.edit(
        contributor,
        page,
        2,
        'x',
        undefined,
        'picked',
        Array(6).fill('x'),
      );
      expect(await failureOf(tooMany)).toMatchObject({ status: 400 });
    });

    it('refuses a view recipient before any model call', async () => {
      await grade('contributor');
      await shareTo('view');
      const failure = await failureOf(writer.edit(contributor, page, 1, '고쳐 줘'));
      expect(failure).toBeInstanceOf(NotFoundException);
      expect(generate).not.toHaveBeenCalled();
    });

    it('refuses a viewer with edit rights before any model call', async () => {
      await grade('viewer');
      await shareTo('edit');
      const failure = await failureOf(writer.edit(contributor, page, 1, '고쳐 줘'));
      expect(failure).toBeInstanceOf(ForbiddenException);
      expect(generate).not.toHaveBeenCalled();
      expect(await artifacts.get(owner, page)).toMatchObject({ revision: 1 });
    });

    it('checks the share again when the answer arrives: a revoke during the call saves nothing', async () => {
      await grade('contributor');
      await shareTo('edit');
      generate.mockImplementationOnce(async () => {
        await db.getRepository(AiArtifactShare).delete({ artifactId: page });
        return answerOf('html', '설문', '<p>늦은 답</p>');
      });
      await expect(writer.edit(contributor, page, 1, '고쳐 줘')).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(await artifacts.get(owner, page)).toMatchObject({
        revision: 1,
        content: { html: PAGE },
      });
    });

    it('checks the grade again when the answer arrives: a downgrade during the call saves nothing', async () => {
      await grade('contributor');
      await shareTo('edit');
      generate.mockImplementationOnce(async () => {
        await db
          .getRepository(AiArtifactShare)
          .update({ artifactId: page }, { permission: 'view' });
        return answerOf('html', '설문', '<p>늦은 답</p>');
      });
      await expect(writer.edit(contributor, page, 1, '고쳐 줘')).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(await artifacts.get(owner, page)).toMatchObject({ revision: 1 });
    });
  });
});
