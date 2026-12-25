import { INestApplication, ExecutionContext } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { MicrosoftController } from './microsoft.controller';
import { MicrosoftSourceService } from './microsoft-source.service';
import { SheetsController } from './sheets.controller';
import { SheetsSourceService } from './sheets-source.service';

describe('Sheets and Microsoft routes', () => {
  const importSheet = jest.fn(async (ownerId: number) => ({ ownerId }));
  const save = jest.fn(async (ownerId: number) => ({ ownerId }));
  let app: INestApplication;
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [SheetsController, MicrosoftController],
      providers: [
        { provide: SheetsSourceService, useValue: { importSheet } },
        { provide: MicrosoftSourceService, useValue: { save } },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({
        // What JwtStrategy.validate leaves on the request.
        canActivate: (context: ExecutionContext) => {
          context.switchToHttp().getRequest().user = { accessKeyData: { id: 7, authVersion: 0 } };
          return true;
        },
      })
      .compile();
    app = module.createNestApplication();
    await app.init();
  });
  afterAll(() => app.close());

  it.each([
    ['/documents/sheets/import', importSheet],
    ['/documents/microsoft/save', save],
  ])('%s stores for the signed-in account', async (path, stored) => {
    const answer = await request(app.getHttpServer()).post(path).send({ code: 'c' });
    expect(answer.status).toBe(201);
    expect(answer.body).toEqual({ ownerId: 7 });
    expect(stored).toHaveBeenCalledWith(7, { code: 'c' });
  });
});
