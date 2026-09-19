import { buildApp } from '../../apps/api/src/app.js';
import { createPostgresStore } from '../../apps/api/src/postgres-store.js';
import {
  AIProvider,
  providerOptionsFromEnv,
} from '../../apps/api/src/provider.js';
import { createApiHandler } from '../lib/api-adapter.js';

export default createApiHandler(async () => {
  const connectionString = process.env.DATABASE_URL;

  if (!connectionString) {
    throw new Error('DATABASE_URL is not configured');
  }

  const provider = new AIProvider(
    providerOptionsFromEnv({
      ...process.env,
      LLM_PROVIDER: 'ollama-cloud',
      LLM_TIMEOUT_MS: '45000',
    }),
  );

  const store = await createPostgresStore(connectionString);

  try {
    const origins = [
      process.env.URL,
      process.env.DEPLOY_PRIME_URL,
      process.env.DEPLOY_URL,
      'https://ai-twins.netlify.app',
    ]
      .filter((value): value is string => !!value)
      .map((value) => new URL(value).origin);

    return await buildApp({
      store,
      provider,
      distributedRateLimit: true,
      generationQueue: {
        maxConcurrent: 4,
        maxQueue: 0,
      },
      trustProxy: 0,
      allowedOrigins: [...new Set(origins)],
    });
  } catch (error) {
    await store.close().catch(() => {});
    throw error;
  }
});

export const config = {
  path: '/api/*',
  excludedPath: '/api/downloads/android.apk',
};