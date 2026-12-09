import { parseEnv } from '@modelrelay/config';
import { buildApp } from './app.js';
import { createReadinessDependencies } from './infra/dependencies.js';
import { initTelemetry } from './observability/bootstrap.js';
import { TelemetryService } from './observability/telemetry.js';

async function main(): Promise<void> {
  const env = parseEnv();
  const telemetryRuntime = await initTelemetry(env);
  const telemetry = new TelemetryService(env.OTEL_SERVICE_NAME);

  const dependencies = createReadinessDependencies(env.DATABASE_URL, env.REDIS_URL);
  const app = await buildApp({ env, dependencies, telemetry });

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    app.log.info({ signal }, 'Shutting down ModelRelay API');
    try {
      await app.close();
      await dependencies.close();
      await telemetryRuntime.shutdown();
      process.exit(0);
    } catch (error) {
      app.log.error({ err: error }, 'Error during shutdown');
      process.exit(1);
    }
  };

  process.on('SIGINT', () => {
    void shutdown('SIGINT');
  });
  process.on('SIGTERM', () => {
    void shutdown('SIGTERM');
  });

  try {
    await app.listen({ host: env.API_HOST, port: env.API_PORT });
    app.log.info(
      {
        host: env.API_HOST,
        port: env.API_PORT,
        metricsEndpoint: telemetryRuntime.metricsEndpoint,
        traceExportEnabled: telemetryRuntime.traceExportEnabled,
      },
      'ModelRelay API listening',
    );
  } catch (error) {
    app.log.error({ err: error }, 'Failed to start ModelRelay API');
    await dependencies.close();
    await telemetryRuntime.shutdown();
    process.exit(1);
  }
}

void main();
