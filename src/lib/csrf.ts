const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

function originOf(url: string | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).origin.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Verifies same-origin for mutating browser requests to /api/** routes.
 * Protects cookie-authenticated endpoints against cross-origin and same-site
 * subdomain CSRF (which SameSite=Lax allows). Non-browser callers without
 * Sec-Fetch-Site, Origin, or Referer headers are permitted.
 */
export function isSameOriginMutation(req: {
  method: string;
  headers: Pick<Headers, "get">;
  requestOrigin: string;
  configuredAppUrl?: string;
}): boolean {
  if (!MUTATING_METHODS.has(req.method.toUpperCase())) return true;

  const secFetchSite = req.headers.get("sec-fetch-site")?.trim().toLowerCase();
  if (secFetchSite && secFetchSite !== "same-origin") {
    return false;
  }

  const allowed = new Set<string>();
  const reqOrig = originOf(req.requestOrigin);
  if (reqOrig) allowed.add(reqOrig);
  const appOrig = originOf(req.configuredAppUrl);
  if (appOrig) allowed.add(appOrig);
  const host = req.headers.get("host")?.trim().toLowerCase();
  if (host && !/[\s/@\\]/.test(host)) {
    allowed.add(`https://${host}`);
    allowed.add(`http://${host}`);
  }

  const origin = req.headers.get("origin")?.trim();
  if (origin) {
    return allowed.has(origin.toLowerCase());
  }

  const referer = req.headers.get("referer")?.trim();
  if (referer) {
    const refOrig = originOf(referer);
    return refOrig !== null && allowed.has(refOrig);
  }

  return true;
}
