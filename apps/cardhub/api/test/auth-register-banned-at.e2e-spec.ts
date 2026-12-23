import type { AddressInfo } from 'node:net';
import type { INestApplication } from '@nestjs/common';
import { createTRPCClient, httpBatchLink } from '@trpc/client';
import { createApp } from '../src/bootstrap/create-app';
import { PrismaService } from '../src/modules/prisma/prisma.service';
import type { AppRouter } from '../src/trpc/trpc.service';

/**
 * #376: the web stores the user returned by auth.register as its session, and
 * the admin route guard only treats a session as an active admin when
 * bannedAt is present and null. This goes over real HTTP with a real
 * @trpc/client, like the web client does.
 */
describe('auth.register returns bannedAt over HTTP (#376)', () => {
  jest.setTimeout(60_000);

  const mark = 'rba' + Date.now().toString(36);
  let app: INestApplication;
  let prisma: PrismaService;
  let baseUrl: string;

  beforeAll(async () => {
    app = await createApp();
    await app.init();
    await app.listen(0);
    prisma = app.get(PrismaService);
    const address = app.getHttpServer().address() as AddressInfo;
    baseUrl = 'http://127.0.0.1:' + address.port;
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { username: { startsWith: mark } } });
    await app.close();
  });

  it('returns bannedAt: null for a newly registered user', async () => {
    const client = createTRPCClient<AppRouter>({
      links: [httpBatchLink({ url: baseUrl + '/trpc' })],
    });
    const result = await client.auth.register.mutate({
      email: mark + '@cardhub.test',
      username: mark,
      password: 'correct-horse',
    });
    expect(result.user).toHaveProperty('bannedAt', null);
    expect(result.user.username).toBe(mark);
  });
});
