import { NativeModules, Platform } from "react-native";
import * as SecureStore from "expo-secure-store";
import AsyncStorage from "@react-native-async-storage/async-storage";
import type { Snapshot } from "@twin/core";
import { defaultServerAddress, normalizeServerAddress } from "./server-address";

export const DEFAULT_SERVER = defaultServerAddress({
  configured: process.env.EXPO_PUBLIC_API_URL,
  platform: Platform.OS,
  development: typeof __DEV__ !== "undefined" && __DEV__,
  browserUrl: Platform.OS === "web" ? globalThis.location?.href : undefined,
  nativeScriptUrl: NativeModules?.SourceCode?.scriptURL,
});
let server = DEFAULT_SERVER;
const SERVER_KEY = "twin.server";
const SESSION_SERVER_KEY = "twin.session.server";
const KEY = "twin.session";
const SNAPSHOT_KEY = "twin.snapshot";
const OFFLINE_KEY = "twin.offline";
let token: string | null = null;
let sessionGeneration = 0;
let cacheGeneration = 0;
let offlinePreference: boolean | null = null;
let storageQueue: Promise<void> = Promise.resolve();

// Native storage is asynchronous. Keep credential changes, cache writes and
// cache deletion in order so a delayed write cannot outlive sign-out.
function serializeStorage<T>(operation: () => Promise<T>): Promise<T> {
  const result = storageQueue.then(operation);
  storageQueue = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

async function readOfflinePreference() {
  if (offlinePreference !== null) return offlinePreference;
  const generation = cacheGeneration;
  const value = (await AsyncStorage.getItem(OFFLINE_KEY)) === "true";
  if (generation === cacheGeneration) offlinePreference = value;
  return offlinePreference ?? false;
}

export function getSessionGeneration() {
  return sessionGeneration;
}
export function getServerAddress() { return server; }
export function restoreServerAddress() {
  const generation = sessionGeneration;
  return serializeStorage(async () => {
    const saved = await AsyncStorage.getItem(SERVER_KEY);
    const preview = "http://192.168.0.177:4318/api";
    const publicServer = "https://ai-twins.netlify.app/api";
    // Version 0.1.0 shipped with this one LAN address. Only its native upgrade
    // to our public default is migrated; custom servers remain a user choice.
    const boundServer = !saved && Platform.OS !== "web" && DEFAULT_SERVER === publicServer
      ? await AsyncStorage.getItem(SESSION_SERVER_KEY)
      : null;
    if (generation === sessionGeneration && Platform.OS !== "web" && DEFAULT_SERVER === publicServer &&
        (saved === preview || (!saved && boundServer === preview))) {
      server = DEFAULT_SERVER;
      token = null;
      sessionGeneration++;
      cacheGeneration++;
      offlinePreference = false;
      // Already inside the storage queue: persist directly, without enqueuing
      // setSession() behind this operation and deadlocking the upgrade.
      await persistSession(null, server);
      await AsyncStorage.removeItem(SERVER_KEY);
      return server;
    }
    if (saved && generation === sessionGeneration) {
      try { server = normalizeServerAddress(saved); } catch { /* Ignore invalid old configuration. */ }
    }
    return server;
  });
}
export function setServerAddress(value: string) {
  const next = value.trim() ? normalizeServerAddress(value) : DEFAULT_SERVER;
  if (next === server) return Promise.resolve(false);
  // Invalidate pending work and credentials before the new address can be used.
  // Every storage operation captures its original server and session generation.
  server = next;
  const clear = setSession(null);
  const save = serializeStorage(() => next
    ? AsyncStorage.setItem(SERVER_KEY, next)
    : AsyncStorage.removeItem(SERVER_KEY));
  return Promise.all([clear, save]).then(() => true);
}
export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}
export function restoreSession() {
  const generation = sessionGeneration;
  const endpoint = server;
  return serializeStorage(async () => {
    const boundServer = Platform.OS === "web"
      ? globalThis.sessionStorage?.getItem(SESSION_SERVER_KEY)
      : await AsyncStorage.getItem(SESSION_SERVER_KEY);
    const saved =
      Platform.OS === "web"
        ? (globalThis.sessionStorage?.getItem(KEY) ?? null)
        : await SecureStore.getItemAsync(KEY);
    if (generation === sessionGeneration && endpoint === server)
      token = boundServer === server ? saved : null;
    return token;
  });
}
export function setSession(value: string | null) {
  const endpoint = server;
  token = value;
  sessionGeneration++;
  cacheGeneration++;
  offlinePreference = false;
  return serializeStorage(() => persistSession(value, endpoint));
}
async function persistSession(value: string | null, endpoint: string) {
    const saveCredential = async () => {
      if (Platform.OS === "web") {
        value
          ? globalThis.sessionStorage?.setItem(KEY, value)
          : globalThis.sessionStorage?.removeItem(KEY);
        value
          ? globalThis.sessionStorage?.setItem(SESSION_SERVER_KEY, endpoint)
          : globalThis.sessionStorage?.removeItem(SESSION_SERVER_KEY);
      } else {
        value
          ? await SecureStore.setItemAsync(KEY, value)
          : await SecureStore.deleteItemAsync(KEY);
      }
    };
    // Attempt every cleanup even if one storage adapter fails. A new sign-in
    // always requires a fresh, explicit opt-in to an offline copy.
    const results = await Promise.allSettled([
      saveCredential(),
      Platform.OS === "web"
        ? AsyncStorage.removeItem(SESSION_SERVER_KEY)
        : value
        ? AsyncStorage.setItem(SESSION_SERVER_KEY, endpoint)
        : AsyncStorage.removeItem(SESSION_SERVER_KEY),
      AsyncStorage.setItem(OFFLINE_KEY, "false"),
      AsyncStorage.removeItem(SNAPSHOT_KEY),
    ]);
    const failure = results.find((result) => result.status === "rejected");
    if (failure?.status === "rejected") throw failure.reason;
}
export async function request<T = Snapshot>(
  path = "/state",
  method = "GET",
  body?: unknown,
): Promise<T> {
  const endpoint = server;
  const credential = token;
  if (!endpoint) throw new ApiError(0, "SERVER_NOT_CONFIGURED", "Set the server address before signing in.");
  const controller = new AbortController();
  // A local model may need to load before generating its first answer.
  const timeout = setTimeout(
    () => controller.abort(),
    path === "/chat" && method === "POST" ? 240000 : 25000,
  );
  try {
    const response = await fetch(endpoint + path, {
      method,
      signal: controller.signal,
      redirect: "error",
      headers: {
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...(credential ? { Authorization: `Bearer ${credential}` } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const data = await response.json().catch(() => { throw new ApiError(response.status, "INVALID_SERVER_RESPONSE", "The server did not return an API response."); });
    if (!response.ok)
      throw new ApiError(
        response.status,
        data.code || "REQUEST_FAILED",
        data.error || "Request failed",
      );
    return data as T;
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(0, controller.signal.aborted ? "SERVER_TIMEOUT" : "SERVER_UNREACHABLE",
      controller.signal.aborted ? "The server took too long to respond." : "Cannot connect to the server.");
  } finally {
    clearTimeout(timeout);
  }
}
export async function testServerConnection(value: string) {
  const endpoint = normalizeServerAddress(value);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);
  try {
    // An address check never sends a user's credentials to the candidate server.
    const response = await fetch(endpoint + "/health", { signal: controller.signal, redirect: "error" });
    const data = await response.json();
    if (!response.ok || data?.ok !== true || typeof data.provider !== "string")
      throw new ApiError(response.status, "INVALID_SERVER_RESPONSE", "This address is not a Twin API server.");
    return data as { ok: true; provider: string; ai?: { status?: string } };
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(0, "SERVER_UNREACHABLE", "Cannot connect to the server.");
  } finally { clearTimeout(timeout); }
}
export const cache = {
  enabled() {
    return serializeStorage(readOfflinePreference);
  },
  enable(value: boolean) {
    const session = sessionGeneration;
    const generation = ++cacheGeneration;
    const enabled = value && !!token;
    offlinePreference = enabled;
    return serializeStorage(async () => {
      if (session !== sessionGeneration || generation !== cacheGeneration)
        return;
      try {
        await AsyncStorage.setItem(OFFLINE_KEY, String(enabled));
        if (!enabled) await AsyncStorage.removeItem(SNAPSHOT_KEY);
      } catch (error) {
        if (session === sessionGeneration && generation === cacheGeneration)
          offlinePreference = false;
        throw error;
      }
    });
  },
  write(snapshot: Snapshot) {
    const owner = token;
    const session = sessionGeneration;
    const generation = cacheGeneration;
    const payload = JSON.stringify({ owner: owner?.slice(-16), server, snapshot });
    const current = () =>
      !!owner &&
      owner === token &&
      session === sessionGeneration &&
      generation === cacheGeneration;
    return serializeStorage(async () => {
      if (!current() || !(await readOfflinePreference()) || !current()) return;
      await AsyncStorage.setItem(SNAPSHOT_KEY, payload);
    });
  },
  read(): Promise<Snapshot | null> {
    const owner = token;
    const session = sessionGeneration;
    const generation = cacheGeneration;
    const current = () =>
      !!owner &&
      owner === token &&
      session === sessionGeneration &&
      generation === cacheGeneration;
    return serializeStorage(async () => {
      if (!current() || !(await readOfflinePreference()) || !current())
        return null;
      const raw = await AsyncStorage.getItem(SNAPSHOT_KEY);
      if (!raw || !current()) return null;
      try {
        const parsed = JSON.parse(raw);
        return parsed.owner === owner!.slice(-16) && parsed.server === server ? parsed.snapshot : null;
      } catch {
        return null;
      }
    });
  },
};
