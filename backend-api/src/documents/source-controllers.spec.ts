import { INestApplication, ExecutionContext } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { DatabaseService } from '../database/database.service';
import { GoogleSheetsProvider } from './google-sheets.provider';
import { MicrosoftController } from './microsoft.controller';
import { MicrosoftSourceService } from './microsoft-source.service';
import { SheetsController } from './sheets.controller';
import { SheetsSourceService } from './sheets-source.service';

describe('Sheets and Microsoft routes', () => {
  const uploadFile = jest.fn(async () => ({ data: { id: 3, name: 'revenue' } }));
  const save = jest.fn(async () => ({ version: 1 }));
  let app: INestApplication;
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [SheetsController, MicrosoftController],
      providers: [
        SheetsSourceService,
        {
          provide: GoogleSheetsProvider,
          useValue: {
            exchange: async () => ({ accessToken: 'token' }),
            values: async () => [
              ['channel', 'revenue'],
              ['organic', '1200'],
            ],
          },
        },
        { provide: DatabaseService, useValue: { uploadFile } },
        { provide: MicrosoftSourceService, useValue: { save } },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({
        // What JwtStrategy.validate leaves on the request.
        canActivate: (context: ExecutionContext) => {
          context.switchToHttp().getRequest().user = { accessKeyData: { id: 7, authVersion: 3 } };
          return true;
        },
      })
      .compile();
    app = module.createNestApplication();
    await app.init();
  });
  afterAll(() => app.close());

  it('registers the sheet as a source of the signed-in account at its current version', async () => {
    const answer = await request(app.getHttpServer())
      .post('/documents/sheets/import')
      .send({
        code: 'c',
        verifier: 'v'.repeat(43),
        spreadsheetId: 'sheet_1234567890',
        range: 'A1:B2',
        name: 'revenue',
      });
    expect(answer.status).toBe(201);
    expect(answer.body).toMatchObject({ databaseId: 3, rowCount: 1 });
    expect(uploadFile).toHaveBeenCalledWith(
      expect.objectContaining({ originalname: 'revenue.csv' }),
      7,
      3,
    );
  });

  it('stores a Microsoft document for the signed-in account', async () => {
    const answer = await request(app.getHttpServer())
      .post('/documents/microsoft/save')
      .send({ code: 'c' });
    expect(answer.status).toBe(201);
    expect(save).toHaveBeenCalledWith({ id: 7, authVersion: 3 }, { code: 'c' });
  });
});
