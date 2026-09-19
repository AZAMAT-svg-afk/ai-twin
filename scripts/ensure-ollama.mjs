import { existsSync, openSync, closeSync, mkdirSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { loadEnvFile } from 'node:process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
const envFile = path.join(root, 'apps/api/.env');
if (existsSync(envFile)) loadEnvFile(envFile);

if (process.env.LLM_PROVIDER === 'ollama') {
  const endpoint = new URL(process.env.OLLAMA_URL || 'http://127.0.0.1:11434');
  if (endpoint.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(endpoint.hostname) || endpoint.username || endpoint.password || endpoint.search || endpoint.hash || endpoint.pathname !== '/') {
    throw new Error('OLLAMA_URL must be a loopback HTTP base URL.');
  }
  const model = process.env.LLM_MODEL || 'qwen3.5:4b';
  const tagsUrl = new URL('/api/tags', endpoint);
  const tags = async () => {
    try {
      const response = await fetch(tagsUrl, { signal: AbortSignal.timeout(2000), redirect: 'error' });
      return response.ok ? await response.json() : null;
    } catch { return null; }
  };
  let available = await tags();
  if (!available && ['127.0.0.1', 'localhost', '[::1]'].includes(endpoint.hostname)) {
    const installed = process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs/Ollama/ollama.exe');
    const executable = installed && existsSync(installed) ? installed : 'ollama';
    const logs = path.join(root, '.tools');
    mkdirSync(logs, { recursive: true });
    const output = openSync(path.join(logs, 'ollama-server.log'), 'a');
    try {
      const child = spawn(executable, ['serve'], {
        detached: true, windowsHide: true, stdio: ['ignore', output, output],
        env: { ...process.env, OLLAMA_HOST: endpoint.host, OLLAMA_NO_CLOUD: '1' },
      });
      child.on('error', () => {});
      child.unref();
    } finally { closeSync(output); }
    for (let attempt = 0; attempt < 15 && !available; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 1000));
      available = await tags();
    }
  }
  const installed = available?.models?.some(item => [item.name, item.model].includes(model));
  if (!installed) {
    console.warn(available
      ? `Ollama is running, but ${model} is missing. Run: ollama pull ${model}`
      : 'Ollama is unavailable. Install it from https://ollama.com/download/windows, then restart the app.');
    console.warn('The app will start and display its AI connection status.');
  } else console.log(`Local AI ready: Ollama / ${model}`);
}
