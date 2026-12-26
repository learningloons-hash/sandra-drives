const TOKEN_URL = "https://www.onemap.gov.sg/api/auth/post/getToken";
const TOKEN_REFRESH_BUFFER_MS = 5 * 60 * 1000;

interface CachedOneMapToken {
  token: string;
  expiresAtMs: number;
}

let cachedFromCredentials: CachedOneMapToken | undefined;

export function clearOneMapAuthCacheForTests(): void {
  cachedFromCredentials = undefined;
}

export function oneMapAuthorizationHeader(token: string): Record<string, string> {
  const trimmed = token.trim();
  if (!trimmed) return {};
  if (/^bearer\s+/i.test(trimmed)) {
    return { Authorization: trimmed };
  }
  return { Authorization: trimmed };
}

async function fetchOneMapTokenFromCredentials(
  email: string,
  password: string,
  fetchImpl: typeof fetch,
): Promise<string | undefined> {
  let res: Response;
  try {
    res = await fetchImpl(TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    return undefined;
  }
  if (!res.ok) return undefined;
  const data = (await res.json()) as {
    access_token?: string;
    expiry_timestamp?: string;
    error?: string;
  };
  if (data.error || !data.access_token) return undefined;
  const expiryMs = data.expiry_timestamp
    ? Number(data.expiry_timestamp) * 1000
    : Date.now() + 3 * 24 * 60 * 60 * 1000;
  cachedFromCredentials = {
    token: data.access_token,
    expiresAtMs: expiryMs,
  };
  return data.access_token;
}

/** Static ONEMAP_TOKEN and/or ONEMAP_EMAIL + ONEMAP_PASSWORD (auto-refresh, ~3 days). */
export async function getOneMapAccessToken(
  fetchImpl: typeof fetch,
  forceRefresh = false,
): Promise<string | undefined> {
  const staticToken = process.env.ONEMAP_TOKEN?.trim();
  const email = process.env.ONEMAP_EMAIL?.trim();
  const password = process.env.ONEMAP_PASSWORD?.trim();

  if (
    !forceRefresh &&
    cachedFromCredentials &&
    Date.now() <
      cachedFromCredentials.expiresAtMs - TOKEN_REFRESH_BUFFER_MS
  ) {
    return cachedFromCredentials.token;
  }

  if (email && password) {
    const fresh = await fetchOneMapTokenFromCredentials(
      email,
      password,
      fetchImpl,
    );
    if (fresh) return fresh;
  }

  return staticToken || undefined;
}