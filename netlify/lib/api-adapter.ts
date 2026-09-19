import { isIP } from 'node:net';
import type { FastifyInstance, HTTPMethods } from 'fastify';

const BODY_LIMIT = 32768;
const METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']);
const HOP_BY_HOP = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade']);
export type FunctionContext = { ip?: string };
class BodyTooLarge extends Error {}

function failure(status: number, code: string, error: string, head = false) {
  return new Response(head ? null : JSON.stringify({ error, code }), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
  });
}

async function readBody(request: Request) {
  const declared = request.headers.get('content-length');
  if (declared && Number(declared) > BODY_LIMIT) throw new BodyTooLarge();
  if (!request.body) return undefined;
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > BODY_LIMIT) {
        await reader.cancel().catch(() => {});
        throw new BodyTooLarge();
      }
      chunks.push(chunk.value);
    }
  } finally { reader.releaseLock(); }
  return Buffer.concat(chunks, bytes);
}

/** Keep the server lazy and reuse its connection pool across warm invocations. */
export function createApiHandler(initialize: () => Promise<FastifyInstance>) {
  let appPromise: Promise<FastifyInstance> | undefined;
  const application = () => {
    if (!appPromise) {
      appPromise = Promise.resolve().then(initialize).catch(() => {
        appPromise = undefined;
        // Configuration strings and provider/database errors may contain secrets.
        throw new Error('API initialization failed');
      });
    }
    return appPromise;
  };
  return async (request: Request, context: FunctionContext = {}) => {
    const head = request.method === 'HEAD';
    if (!METHODS.has(request.method)) return failure(405, 'METHOD_NOT_ALLOWED', 'This request method is not supported.', head);
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) return failure(404, 'NOT_FOUND', 'The API route was not found.', head);
    let payload: Buffer | undefined;
    try { payload = await readBody(request); }
    catch (error) {
      return error instanceof BodyTooLarge
        ? failure(413, 'PAYLOAD_TOO_LARGE', 'The request is too large.', head)
        : failure(400, 'INVALID_REQUEST', 'The request body could not be read.', head);
    }
    try {
      const app = await application();
      const headers: Record<string, string> = {};
      for (const [name, value] of request.headers) {
        if (!HOP_BY_HOP.has(name) && name !== 'forwarded' && !name.startsWith('x-forwarded-')) headers[name] = value;
      }
      // Rate limits use platform metadata, never a caller-supplied forwarding header.
      const remoteAddress = context.ip && isIP(context.ip) ? context.ip : '127.0.0.1';
      const result = await app.inject({
        method: request.method as HTTPMethods,
        url: url.pathname + url.search,
        headers,
        remoteAddress,
        ...(payload === undefined ? {} : { payload }),
      });
      const responseHeaders = new Headers();
      for (const [name, value] of Object.entries(result.headers)) {
        if (value === undefined || HOP_BY_HOP.has(name.toLowerCase())) continue;
        for (const entry of Array.isArray(value) ? value : [value]) responseHeaders.append(name, String(entry));
      }
      const noBody = head || [204, 205, 304].includes(result.statusCode);
      return new Response(noBody ? null : new Uint8Array(result.rawPayload), { status: result.statusCode, headers: responseHeaders });
    } catch {
      return failure(503, 'SERVICE_UNAVAILABLE', 'The server is temporarily unavailable. Please try again shortly.', head);
    }
  };
}
