// Keep address resolution independent of native adapters so phone and browser
// development hosts can be checked without running a simulator.
export function isLocalServer(hostname: string) {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "localhost" || host === "::1" || host.endsWith(".local")) return true;
  const octets = host.split(".").map(Number);
  if (octets.length !== 4 || octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  return octets[0] === 10 || octets[0] === 127 ||
    (octets[0] === 192 && octets[1] === 168) ||
    (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31);
}

export function normalizeServerAddress(value: string) {
  const input = value.trim();
  if (!input || input.length > 2048) throw new Error("INVALID_SERVER_URL");
  let url: URL;
  try { url = new URL(input); } catch { throw new Error("INVALID_SERVER_URL"); }
  if (url.username || url.password || url.search || url.hash ||
      !["http:", "https:"].includes(url.protocol) ||
      (url.protocol === "http:" && !isLocalServer(url.hostname))) {
    throw new Error("INVALID_SERVER_URL");
  }
  url.pathname = url.pathname.replace(/\/+$/, "") || "/api";
  return url.toString().replace(/\/$/, "");
}

export function defaultServerAddress(options: {
  configured?: string;
  platform: string;
  development: boolean;
  browserUrl?: string;
  nativeScriptUrl?: string;
}) {
  if (options.configured?.trim()) {
    try {
      const configured = options.configured.trim();
      if (options.platform === "web" && configured.startsWith("/") && !configured.startsWith("//") && options.browserUrl)
        return normalizeServerAddress(new URL(configured, options.browserUrl).toString());
      return normalizeServerAddress(configured);
    } catch { return ""; }
  }
  const source = options.platform === "web" ? options.browserUrl : options.nativeScriptUrl;
  if (!source) return "";
  try {
    const url = new URL(source);
    if (options.platform !== "web" && !options.development) return "";
    if (options.development) url.port = "4318";
    url.pathname = "/api";
    url.search = "";
    url.hash = "";
    return normalizeServerAddress(url.toString());
  } catch { return ""; }
}
