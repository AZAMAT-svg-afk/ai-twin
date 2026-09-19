import { existsSync } from 'node:fs';
import { loadEnvFile } from 'node:process';
import { fileURLToPath } from 'node:url';

const env = fileURLToPath(new URL('../apps/api/.env', import.meta.url));
if (existsSync(env)) loadEnvFile(env);
const endpoint = new URL(process.env.OLLAMA_URL || 'http://127.0.0.1:11434');
if (endpoint.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(endpoint.hostname) || endpoint.username || endpoint.password || endpoint.search || endpoint.hash || endpoint.pathname !== '/') throw new Error('This script only manages a loopback HTTP Ollama server.');
const model = process.env.LLM_MODEL || 'qwen3.5:4b';
if (model.includes('cloud')) throw new Error('Choose a local model.');
console.log(`Downloading ${model} into local Ollama storage...`);
const response = await fetch(new URL('/api/pull', endpoint), {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model, stream: true }),
});
if (!response.ok || !response.body) throw new Error(`Ollama pull failed: ${response.status}`);
let buffer = '', previous = '';
for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
  buffer += chunk;
  let end;
  while ((end = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, end); buffer = buffer.slice(end + 1);
    if (!line.trim()) continue;
    const row = JSON.parse(line);
    if (row.error) throw new Error(row.error);
    const percent = row.total ? Math.floor(20 * (row.completed || 0) / row.total) * 5 : undefined;
    const progress = `${row.status}${percent === undefined ? '' : ` ${percent}%`}`;
    if (progress !== previous) { console.log(progress); previous = progress; }
  }
}
