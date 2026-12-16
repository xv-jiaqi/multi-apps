import { PassThrough } from 'node:stream';
import express from 'express';
import pinoHttp from 'pino-http';
import request from 'supertest';
import { z } from 'zod';
import { CREDENTIAL_HEADERS } from '../common/credential-headers';
import { attachLogLineReader, createHttpLoggerOptions } from './http-logger';

const logLineSchema = z.looseObject({
  requestId: z.string().nullable().optional(),
  message: z.unknown().optional(),
});

function requestIdKeyCount(line: string): number {
  return line.split('"requestId":').length - 1;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function listen(stream: PassThrough): string[] {
  const lines: string[] = [];
  attachLogLineReader(stream, (line) => {
    if (line.length > 0) lines.push(line);
  });
  return lines;
}

function parseLines(lines: string[]) {
  return lines.map((line) => logLineSchema.parse(JSON.parse(line)));
}

function statusCodeOf(line: unknown): number | undefined {
  if (typeof line !== 'object' || line === null || !('res' in line)) return undefined;
  const res = line.res;
  if (typeof res !== 'object' || res === null || !('statusCode' in res)) return undefined;
  return typeof res.statusCode === 'number' ? res.statusCode : undefined;
}

describe('http logger', () => {
  const previous = process.env.LOG_LEVEL;

  afterEach(() => {
    if (previous === undefined) delete process.env.LOG_LEVEL;
    else process.env.LOG_LEVEL = previous;
  });

  it('falls back to info when LOG_LEVEL is missing or invalid', () => {
    delete process.env.LOG_LEVEL;
    expect(createHttpLoggerOptions().level).toBe('info');
    process.env.LOG_LEVEL = 'debug';
    expect(createHttpLoggerOptions().level).toBe('debug');
    process.env.LOG_LEVEL = 'nope';
    expect(createHttpLoggerOptions().level).toBe('info');
  });

  it('echoes a valid id, replaces a bad one, and puts that id on every request line', async () => {
    const stream = new PassThrough();
    const lines = listen(stream);
    const middleware = pinoHttp(createHttpLoggerOptions(), stream);
    middleware.logger.info('startup');

    const app = express();
    app.use(middleware);
    app.use(express.json());
    app.get('/ok', (req, res) => {
      req.log.info('handler-log');
      res.status(204).end();
    });
    app.post('/secret', (_req, res) => {
      res.setHeader('Authorization', 'Bearer LEAK_RES_AUTH');
      res.setHeader('Cookie', 'session=LEAK_RES_COOKIE');
      res.setHeader('Set-Cookie', 'sid=LEAK_SET_COOKIE');
      res.status(400).json({ ok: false });
    });

    const ok = await request(app).get('/ok').set('X-Request-Id', '  edge-7  ');
    expect(ok.status).toBe(204);
    expect(ok.headers['x-request-id']).toBe('edge-7');

    const bad = await request(app)
      .post('/secret')
      .set('X-Request-Id', 'id,other')
      .set('Authorization', 'Bearer LEAK_AUTH_MARKER')
      .set('Cookie', 'session=LEAK_COOKIE_MARKER')
      .set('Set-Cookie', 'sid=LEAK_REQ_SET_COOKIE')
      .set('X-Forwarded-For', '203.0.113.10')
      .send({ SECRET_BODY_MARKER: true });
    expect(bad.status).toBe(400);
    expect(bad.headers['x-request-id']).toMatch(UUID);
    expect(bad.headers['x-request-id']).not.toContain('id,other');

    const missing = await request(app).get('/ok');
    expect(missing.headers['x-request-id']).toMatch(UUID);

    const withQuery = await request(app)
      .get('/trpc/auth.verify')
      .query({ input: 'LEAK_QUERY_INPUT', token: 'LEAK_QUERY_TOKEN', page: '2' })
      .set('X-Request-Id', 'query-1');
    expect(withQuery.headers['x-request-id']).toBe('query-1');

    for (const line of lines) {
      const count = requestIdKeyCount(line);
      if (line.includes('"message":"startup"')) {
        expect(count).toBe(0);
        continue;
      }
      expect(count).toBe(1);
      expect(line).not.toContain('"requestId":null');
    }

    const echoed = bad.headers['x-request-id'];
    expect(typeof echoed).toBe('string');
    if (typeof echoed !== 'string') {
      throw new Error('missing request id');
    }
    const rejectedRaw = lines.find(
      (line) => line.includes(`"requestId":"${echoed}"`) && line.includes('"statusCode":400'),
    );
    expect(rejectedRaw).toBeDefined();
    if (rejectedRaw === undefined) {
      throw new Error('missing completion log');
    }
    const rejectedLogged = z
      .object({
        req: z
          .object({
            headers: z
              .object({
                authorization: z.literal('[Redacted]'),
                cookie: z.literal('[Redacted]'),
                'set-cookie': z.literal('[Redacted]'),
                'x-forwarded-for': z.literal('203.0.113.10'),
              })
              .loose(),
          })
          .loose(),
        res: z
          .object({
            headers: z
              .object({
                authorization: z.literal('[Redacted]'),
                cookie: z.literal('[Redacted]'),
                'set-cookie': z.literal('[Redacted]'),
              })
              .loose(),
          })
          .loose(),
      })
      .loose()
      .parse(JSON.parse(rejectedRaw));
    expect(rejectedLogged.req.headers.authorization).toBe('[Redacted]');

    const parsed = parseLines(lines);
    expect(
      parsed.every((line) => line.requestId === undefined || typeof line.requestId === 'string'),
    ).toBe(true);
    expect(parsed.some((line) => line.message === 'startup' && line.requestId === undefined)).toBe(
      true,
    );

    const handler = parsed.find((line) => line.message === 'handler-log');
    expect(handler?.requestId).toBe('edge-7');

    const rejected = parsed.find(
      (line) => line.requestId === bad.headers['x-request-id'] && statusCodeOf(line) === 400,
    );
    expect(rejected).toBeDefined();
    const serialized = JSON.stringify(parsed);
    expect(serialized).not.toContain('LEAK_AUTH_MARKER');
    expect(serialized).not.toContain('LEAK_COOKIE_MARKER');
    expect(serialized).not.toContain('SECRET_BODY_MARKER');
    expect(serialized).not.toContain('id,other');
    expect(serialized).not.toContain('LEAK_QUERY_INPUT');
    expect(serialized).not.toContain('LEAK_QUERY_TOKEN');
    expect(serialized).toContain('[Redacted]');
    expect(serialized).toContain('page');
  });

  it('redacts bracket forms of secret query keys and leaves neighboring names', async () => {
    const stream = new PassThrough();
    const lines = listen(stream);
    const middleware = pinoHttp(createHttpLoggerOptions(), stream);
    const app = express();
    app.use(middleware);
    app.get('/ok', (_req, res) => {
      res.status(204).end();
    });

    const response = await request(app).get(
      '/ok?token[]=LEAK_BRACKET_TOKEN&input[a]=LEAK_BRACKET_INPUT&TOKEN[0]=LEAK_BRACKET_UPPER&input%5Ba%5D=LEAK_BRACKET_ENC&tokens[]=KEEP_TOKENS_BRACKET&filter[token]=KEEP_FILTER_TOKEN&q=token',
    );
    expect(response.status).toBe(204);

    const serialized = lines.join('\n');
    expect(serialized).not.toContain('LEAK_BRACKET_TOKEN');
    expect(serialized).not.toContain('LEAK_BRACKET_INPUT');
    expect(serialized).not.toContain('LEAK_BRACKET_UPPER');
    expect(serialized).not.toContain('LEAK_BRACKET_ENC');
    expect(serialized).toContain('KEEP_TOKENS_BRACKET');
    expect(serialized).toContain('KEEP_FILTER_TOKEN');
    expect(serialized).toContain('token[]');
    expect(serialized).toContain('tokens[]');
    expect(serialized).toContain('filter[token]');
    expect(serialized).toContain('[Redacted]');
  });

  it('redacts the WeChat callback signature, nonce, timestamp and echostr (CH-254)', async () => {
    const stream = new PassThrough();
    const lines = listen(stream);
    const middleware = pinoHttp(createHttpLoggerOptions(), stream);
    const app = express();
    app.use(middleware);
    app.get('/internal/wechat/media-check', (_req, res) => {
      res.status(204).end();
    });

    const response = await request(app).get(
      '/internal/wechat/media-check?signature=LEAK_WX_SIG&timestamp=LEAK_WX_TS&nonce=LEAK_WX_NONCE&echostr=LEAK_WX_ECHO&Signature=LEAK_WX_UPPER&keep=KEEP_WX',
    );
    expect(response.status).toBe(204);

    const serialized = lines.join('\n');
    for (const leak of [
      'LEAK_WX_SIG',
      'LEAK_WX_TS',
      'LEAK_WX_NONCE',
      'LEAK_WX_ECHO',
      'LEAK_WX_UPPER',
    ]) {
      expect(serialized).not.toContain(leak);
    }
    expect(serialized).toContain('KEEP_WX');
  });

  it('redacts the secure-mode msg_signature and the openid in the request URL and query (CH-257)', async () => {
    const stream = new PassThrough();
    const lines = listen(stream);
    const middleware = pinoHttp(createHttpLoggerOptions(), stream);
    const app = express();
    app.use(middleware);
    app.post('/internal/wechat/media-check', (_req, res) => {
      res.status(204).end();
    });

    const response = await request(app).post(
      '/internal/wechat/media-check?openid=LEAK_WX_OPENID&encrypt_type=aes&msg_signature=LEAK_WX_MSGSIG&timestamp=LEAK_WX_TS&nonce=LEAK_WX_NONCE&Msg_Signature=LEAK_WX_MSGUPPER&OPENID[]=LEAK_WX_OPENARR&keep=KEEP_WX',
    );
    expect(response.status).toBe(204);

    const serialized = lines.join('\n');
    for (const leak of [
      'LEAK_WX_OPENID',
      'LEAK_WX_MSGSIG',
      'LEAK_WX_MSGUPPER',
      'LEAK_WX_OPENARR',
      'LEAK_WX_TS',
      'LEAK_WX_NONCE',
    ]) {
      expect(serialized).not.toContain(leak);
    }
    expect(serialized).toContain('KEEP_WX');
    expect(serialized).toContain('encrypt_type=aes');
  });

  it('redacts unpaired brackets and a value whose key fails to decode', async () => {
    const stream = new PassThrough();
    const lines = listen(stream);
    const middleware = pinoHttp(createHttpLoggerOptions(), stream);
    const app = express();
    app.use(middleware);
    app.get('/ok', (_req, res) => {
      res.status(204).end();
    });

    const response = await request(app).get(
      '/ok?token[=LEAK_OPEN&token]=LEAK_CLOSE&token%5B=LEAK_ENC_OPEN&token[a]b=LEAK_MID&token%5B%E0%A4%A%5D=LEAK_BAD_KEY&tokens[]=KEEP_TOKENS_BRACKET&filter[token]=KEEP_FILTER_TOKEN&tokenize=KEEP_TOKENIZE&code_challenge[x]=KEEP_CODE_CHALLENGE&code[x]=LEAK_CODE_BRACKET',
    );
    expect(response.status).toBe(204);

    const badValue = await request(app).get('/ok?token=%E0%A4%A');
    expect(badValue.status).toBe(204);

    const serialized = lines.join('\n');
    for (const leak of [
      'LEAK_OPEN',
      'LEAK_CLOSE',
      'LEAK_ENC_OPEN',
      'LEAK_MID',
      'LEAK_BAD_KEY',
      'LEAK_CODE_BRACKET',
    ]) {
      expect(serialized).not.toContain(leak);
    }
    expect(serialized).toContain('KEEP_TOKENS_BRACKET');
    expect(serialized).toContain('KEEP_FILTER_TOKEN');
    expect(serialized).toContain('KEEP_TOKENIZE');
    expect(serialized).toContain('KEEP_CODE_CHALLENGE');
    expect(serialized).toContain('token[');
    expect(serialized).toContain('token]');
    expect(serialized).toContain('token%5B%E0%A4%A%5D=');
    expect(serialized).toContain('tokens[]');
    expect(serialized).toContain('filter[token]');
    expect(serialized).toContain('[Redacted]');
    const valueLine = lines.find((line) => line.includes('token=%5BRedacted%5D'));
    expect(valueLine).toBeDefined();
    expect(valueLine).not.toContain('%E0%A4%A');
  });

  it('splits token[a&b] on the ampersand and leaves the second value', async () => {
    const stream = new PassThrough();
    const lines = listen(stream);
    const middleware = pinoHttp(createHttpLoggerOptions(), stream);
    const app = express();
    app.use(middleware);
    app.get('/ok', (_req, res) => {
      res.status(204).end();
    });

    const response = await request(app).get('/ok?token[a&b]=GAPAMP&keep=1');
    expect(response.status).toBe(204);
    const serialized = lines.join('\n');
    expect(serialized).toContain('token[a=%5BRedacted%5D');
    expect(serialized).toContain('"b]":"GAPAMP"');
    expect(serialized).toContain('keep=1');
  });

  it('redacts every credential header on the request line, x-api-key included', async () => {
    const stream = new PassThrough();
    const lines = listen(stream);
    const middleware = pinoHttp(createHttpLoggerOptions(), stream);
    const app = express();
    app.use(middleware);
    app.get('/ok', (_req, res) => {
      res.setHeader('X-Api-Key', 'LEAK_RES_API_KEY');
      res.status(204).end();
    });

    const headers = Object.fromEntries([
      ...CREDENTIAL_HEADERS.map((name) => [name, `LEAK_${name.toUpperCase()}_VALUE`] as const),
      ['x-api-key', 'LEAK_X_API_KEY_MARKER'] as const,
      ['x-forwarded-for', '203.0.113.10'] as const,
    ]);
    const response = await request(app).get('/ok').set(headers);
    expect(response.status).toBe(204);

    const serialized = lines.join('\n');
    expect(serialized).not.toContain('LEAK_');
    expect(serialized).toContain('203.0.113.10');
    const completion = lines.find((line) => line.includes('"statusCode":204'));
    expect(completion).toBeDefined();
    const logged = z
      .object({
        req: z.object({ headers: z.record(z.string(), z.unknown()) }).loose(),
        res: z.object({ headers: z.record(z.string(), z.unknown()) }).loose(),
      })
      .loose()
      .parse(JSON.parse(completion ?? ''));
    expect(logged.req.headers['x-api-key']).toBe('[Redacted]');
    expect(logged.res.headers['x-api-key']).toBe('[Redacted]');
  });
});
