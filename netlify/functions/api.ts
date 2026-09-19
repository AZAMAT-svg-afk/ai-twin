import { buildApp } from '../../apps/api/src/app.js';
import { createPostgresStore } from '../../apps/api/src/postgres-store.js';
import {
  AIProvider,
  providerOptionsFromEnv,
} from '../../apps/api/src/provider.js';

let appPromise: ReturnType<typeof buildApp> | undefined;

async function getApp() {
  if (!appPromise) {
    appPromise = (async () => {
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

      return buildApp({
        store,
        provider,
        distributedRateLimit: true,
        generationQueue: {
          maxConcurrent: 4,
          maxQueue: 0,
        },
        trustProxy: 0,
        allowedOrigins: [
          'https://ai-twins.netlify.app',
        ],
      });
    })();
  }

  return appPromise;
}

export const handler = async (event: any) => {
  try {
    const app = await getApp();

    let path = event.path || '/';

    // Если запрос пришёл через Netlify redirect:
    if (path.startsWith('/.netlify/functions/api/')) {
      path = '/api/' + path.substring(
        '/.netlify/functions/api/'.length
      );
    }

    if (path === '/.netlify/functions/api') {
      path = '/api';
    }

    const params = new URLSearchParams();

    for (const [key, value] of Object.entries(
      event.queryStringParameters || {},
    )) {
      if (value != null) {
        params.set(key, String(value));
      }
    }

    const query = params.toString();

    const url = query
      ? `${path}?${query}`
      : path;

    let payload: Buffer | undefined;

    if (event.body != null) {
      payload = event.isBase64Encoded
        ? Buffer.from(event.body, 'base64')
        : Buffer.from(event.body, 'utf8');
    }

    const result = await app.inject({
      method: event.httpMethod || 'GET',
      url,
      headers: event.headers || {},
      remoteAddress:
        event.headers?.['x-nf-client-connection-ip']
        || '127.0.0.1',
      ...(payload ? { payload } : {}),
    });

    const headers: Record<string, string> = {};

    for (const [name, value] of Object.entries(result.headers)) {
      if (value != null && !Array.isArray(value)) {
        headers[name] = String(value);
      }
    }

    return {
      statusCode: result.statusCode,
      headers,
      body: result.rawPayload.toString('base64'),
      isBase64Encoded: true,
    };
  } catch (error) {
    console.error('API ERROR:', error);

    return {
      statusCode: 503,
      headers: {
        'content-type': 'application/json; charset=utf-8',
      },
      body: JSON.stringify({
        error: 'SERVICE_UNAVAILABLE',
      }),
    };
  }
};