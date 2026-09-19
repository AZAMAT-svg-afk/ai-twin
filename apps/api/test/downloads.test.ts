import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { buildApp } from '../src/app.js';
import { AIProvider } from '../src/provider.js';

test('Android download is public only for the explicitly configured file and supports HEAD', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'twin-apk-test-'));
  const path = join(directory, 'fixture.apk');
  const bytes = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 0xff, 0x80, 0x41]);
  writeFileSync(path, bytes);
  writeFileSync(join(directory, 'private.txt'), 'Do not expose this file.');
  try {
    for (const configured of ['', join(directory, 'missing.apk'), directory, path]) {
      const app = await buildApp({ dbPath: ':memory:', provider: new AIProvider({ provider: 'local' }), androidApkPath: configured });
      try {
        const response = await app.inject('/api/downloads/android.apk');
        if (configured !== path) {
          assert.equal(response.statusCode, 404);
          assert.equal(response.json().code, 'APK_UNAVAILABLE');
          assert.equal(response.body.includes(directory), false);
          continue;
        }
        assert.equal(response.statusCode, 200);
        assert.deepEqual(response.rawPayload, bytes);
        assert.equal(response.headers['content-type'], 'application/vnd.android.package-archive');
        assert.equal(response.headers['content-length'], String(bytes.length));
        assert.equal(response.headers['content-disposition'], 'attachment; filename="ai-twin-android.apk"');
        assert.equal(response.headers['x-content-type-options'], 'nosniff');
        const head = await app.inject({ method: 'HEAD', url: '/api/downloads/android.apk' });
        assert.equal(head.statusCode, 200); assert.equal(head.body, '');
        assert.equal(head.headers['content-length'], String(bytes.length));
        assert.equal(head.headers['content-type'], 'application/vnd.android.package-archive');
        const fixed = await app.inject('/api/downloads/android.apk?path=private.txt');
        assert.deepEqual(fixed.rawPayload, bytes);
        assert.notEqual((await app.inject('/api/downloads/private.txt')).statusCode, 200);
      } finally { await app.close(); }
    }
  } finally {
    assert.ok(resolve(directory).startsWith(resolve(tmpdir()) + '\\') || resolve(directory).startsWith(resolve(tmpdir()) + '/'));
    assert.ok(directory.includes('twin-apk-test-'));
    rmSync(directory, { recursive: true, force: true });
  }
});
