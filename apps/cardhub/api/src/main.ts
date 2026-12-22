import 'reflect-metadata';
// Sentry MUST be imported and initialised before any other module that we want
// to trace. Keeping the side-effect import on top guarantees the global hub is
// ready by the time NestFactory.create runs.
import * as Sentry from '@sentry/node';
import { sentryInitOptions } from './common/sentry-options';

if (process.env.SENTRY_DSN) {
  Sentry.init(sentryInitOptions(process.env));
}

// Before routers and env schemas. Object schemas call `new Function` unless jitless is already set.
import './configure-zod';
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createApp } from './bootstrap/create-app';
import { uploadsProductionHttpsViolations } from './modules/uploads/uploads.config';
import { installHttpDrain } from './bootstrap/graceful-shutdown';

async function bootstrap(): Promise<void> {
  const app = await createApp();
  // Own SIGTERM/SIGINT handling: drain first, then app.close() runs Nest's
  // resource hooks. enableShutdownHooks() would re-send the signal on exit.
  installHttpDrain(app);
  const logger = new Logger('Bootstrap');
  const uploadsHttpsViolations = uploadsProductionHttpsViolations(process.env);
  if (uploadsHttpsViolations.length > 0) {
    logger.warn(
      'Uploads storage is not configured: unless ENV_NAME is staging, development, test or empty, these must start with https://: ' +
        uploadsHttpsViolations.join(', '),
    );
  }

  const config = app.get(ConfigService);

  const port = config.get<number>('PORT', 4000);
  await app.listen(port);
  logger.log(`HTTP       ready at http://localhost:${port}`);
  logger.log(`tRPC       ready at http://localhost:${port}/trpc`);
  logger.log(`Health     ready at http://localhost:${port}/health`);
}

bootstrap().catch((err) => {
  // eslint-disable-next-line no-console
  console.error('Fatal bootstrap error:', err);
  process.exit(1);
});
