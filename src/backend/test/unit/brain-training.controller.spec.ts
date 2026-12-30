import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import request from 'supertest';
import { BrainTrainingController } from '../../src/modules/brain-training/brain-training.controller';
import { BrainTrainingService } from '../../src/modules/brain-training/brain-training.service';
import { JwtStrategy } from '../../src/modules/auth/jwt.strategy';
import { AuthService } from '../../src/modules/auth/auth.service';

describe('brain training HTTP/JWT boundary', () => {
  let app: INestApplication;
  let token: string;
  const attemptId = '98298cd2-3832-476a-bf37-87f69d17c677';
  const secret = 'brain-training-test-only-jwt-secret';
  const service = {
    themes: jest.fn(() => ({ themes: [] })),
    create: jest.fn(() => ({ attemptId })),
    complete: jest.fn(() => ({ attemptId, score: 100 })),
  };
  const validCreate = { childId: 3, theme: 'count', difficulty: 'beginner' };
  const validComplete = {
    answers: Array.from({ length: 5 }, (_, questionIndex) => ({
      questionIndex,
      firstCorrect: true,
      retries: 0,
      selectedIndex: 0,
    })),
    durationSec: 40,
  };

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [BrainTrainingController],
      providers: [
        JwtStrategy,
        { provide: ConfigService, useValue: new ConfigService({ JWT_SECRET: secret }) },
        {
          provide: AuthService,
          useValue: { validateUser: jest.fn(async (id: number) => (id === 1 ? { id } : null)) },
        },
        { provide: BrainTrainingService, useValue: service },
      ],
    }).compile();
    app = module.createNestApplication();
    app.setGlobalPrefix('api');
    app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true }));
    await app.init();
    token = new JwtService({ secret }).sign({ sub: 1, type: 'parent' });
  });
  afterAll(async () => {
    await app?.close();
  });
  beforeEach(() => jest.clearAllMocks());

  it('requires JWT on all three routes', async () => {
    await request(app.getHttpServer()).get('/api/brain-training/themes').expect(401);
    await request(app.getHttpServer())
      .post('/api/brain-training/attempts')
      .send(validCreate)
      .expect(401);
    await request(app.getHttpServer())
      .post(`/api/brain-training/attempts/${attemptId}/complete`)
      .send(validComplete)
      .expect(401);
  });

  it('rejects invalid/expired JWTs and deleted users', async () => {
    const jwt = new JwtService({ secret });
    for (const invalid of [
      'invalid',
      jwt.sign({ sub: 1, type: 'parent' }, { expiresIn: -1 }),
      jwt.sign({ sub: 999, type: 'child' }),
    ]) {
      await request(app.getHttpServer())
        .get('/api/brain-training/themes')
        .auth(invalid, { type: 'bearer' })
        .expect(401);
    }
  });

  it('routes validated requests and the authenticated identity to the service', async () => {
    await request(app.getHttpServer())
      .get('/api/brain-training/themes')
      .auth(token, { type: 'bearer' })
      .expect(200);
    await request(app.getHttpServer())
      .post('/api/brain-training/attempts')
      .auth(token, { type: 'bearer' })
      .send(validCreate)
      .expect(201, { attemptId });
    expect(service.create).toHaveBeenCalledWith(
      expect.objectContaining({ sub: 1, type: 'parent' }),
      validCreate,
    );
    await request(app.getHttpServer())
      .post(`/api/brain-training/attempts/${attemptId}/complete`)
      .auth(token, { type: 'bearer' })
      .send(validComplete)
      .expect(201, { attemptId, score: 100 });
    expect(service.complete).toHaveBeenCalledWith(
      expect.objectContaining({ sub: 1 }),
      attemptId,
      validComplete,
    );
  });

  it('rejects arbitrary scenes, client scores, malformed ids and nested answers', async () => {
    await request(app.getHttpServer())
      .post('/api/brain-training/attempts')
      .auth(token, { type: 'bearer' })
      .send({ ...validCreate, scene: '<b>unsafe</b>' })
      .expect(400);
    const endpoint = `/api/brain-training/attempts/${attemptId}/complete`;
    await request(app.getHttpServer())
      .post(endpoint)
      .auth(token, { type: 'bearer' })
      .send({ ...validComplete, score: 100 })
      .expect(400);
    await request(app.getHttpServer())
      .post(endpoint)
      .auth(token, { type: 'bearer' })
      .send({
        ...validComplete,
        answers: validComplete.answers.map((a) => ({ ...a, retries: -1 })),
      })
      .expect(400);
    await request(app.getHttpServer())
      .post('/api/brain-training/attempts/not-a-uuid/complete')
      .auth(token, { type: 'bearer' })
      .send(validComplete)
      .expect(400);
    expect(service.create).not.toHaveBeenCalled();
    expect(service.complete).not.toHaveBeenCalled();
  });
});
