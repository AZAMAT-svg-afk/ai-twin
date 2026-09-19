import { createHash, randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { AsyncStore } from './async-store.js';
const now = () => new Date().toISOString();

const scrypt = promisify(scryptCallback);
export async function hashPassword(password: string) {
  const salt = randomBytes(16).toString('hex');
  const key = await scrypt(password, salt, 64) as Buffer;
  return `scrypt:${salt}:${key.toString('hex')}`;
}
export async function checkPassword(password: string, hash: string) {
  const [, salt, hex] = hash.split(':');
  if (!salt || !hex) return false;
  const supplied = await scrypt(password, salt, 64) as Buffer;
  const expected = Buffer.from(hex, 'hex');
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}
export const tokenHash = (token: string) => createHash('sha256').update(token).digest('hex');
export async function createSession(store: Pick<AsyncStore, 'run'>, user: string, ttlMs: number) {
  const token = randomBytes(32).toString('base64url');
  await store.run('DELETE FROM sessions WHERE expires_at<=?', now());
  await store.run('INSERT INTO sessions VALUES (?,?,?,?)', tokenHash(token), user, now(), new Date(Date.now() + ttlMs).toISOString());
  return token;
}

