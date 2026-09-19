// The old proxy allowed anonymous requests to spend the provider's quota.
// Keep a clear response at its former URL, with no provider call or credentials.
export default async request => new Response(request.method === 'HEAD' ? null : JSON.stringify({
  error: 'This endpoint has been retired. Sign in through the app and use /api/chat.',
  code: 'ENDPOINT_RETIRED',
}), {
  status: 410,
  headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
});
