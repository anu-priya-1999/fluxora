export interface SecurityHeader {
  readonly key: string;
  readonly value: string;
}

export interface SecurityHeadersEnv {
  readonly NODE_ENV?: string | undefined;
  readonly NEXT_PUBLIC_APP_URL?: string | undefined;
  readonly VERCEL_PROJECT_PRODUCTION_URL?: string | undefined;
  readonly FLUXORA_API_URL?: string | undefined;
  readonly NEXT_PUBLIC_API_URL?: string | undefined;
  readonly NEXT_PUBLIC_WS_URL?: string | undefined;
  readonly NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY?: string | undefined;
  readonly NEXT_PUBLIC_CLERK_FRONTEND_API?: string | undefined;
  readonly FLUXORA_ENABLE_HSTS?: string | undefined;
}

const CLERK_TURNSTILE_ORIGIN = "https://challenges.cloudflare.com";
const CLERK_IMAGE_ORIGIN = "https://img.clerk.com";
const DEFAULT_CLERK_ACCOUNTS_ORIGIN = "https://*.clerk.accounts.dev";

function normalizeOrigin(raw: string | undefined): string | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return undefined;
  }
  const withScheme =
    trimmed.startsWith("http://") ||
    trimmed.startsWith("https://") ||
    trimmed.startsWith("ws://") ||
    trimmed.startsWith("wss://")
      ? trimmed
      : `https://${trimmed}`;

  try {
    return new URL(withScheme).origin;
  } catch {
    return undefined;
  }
}

function toWebSocketOrigin(httpOrigin: string): string | undefined {
  try {
    const url = new URL(httpOrigin);
    if (url.protocol === "https:") {
      return `wss://${url.host}`;
    }
    if (url.protocol === "http:") {
      return `ws://${url.host}`;
    }
    if (url.protocol === "wss:" || url.protocol === "ws:") {
      return url.origin;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

/**
 * Decodes the Clerk Frontend API host from NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY
 * (`pk_test_<base64>` / `pk_live_<base64>`) when available so CSP can allow
 * the exact instance origin without broad wildcards.
 */
export function extractClerkOriginFromPublishableKey(
  publishableKey: string | undefined,
): string | undefined {
  if (publishableKey === undefined) {
    return undefined;
  }
  const trimmed = publishableKey.trim();
  const match = /^pk_(?:test|live)_([A-Za-z0-9+/=_-]+)$/.exec(trimmed);
  if (!match || !match[1]) {
    return undefined;
  }

  try {
    const decoded = Buffer.from(match[1], "base64")
      .toString("utf8")
      .replace(/\$+$/, "")
      .trim();
    if (decoded.length === 0 || !/^[a-zA-Z0-9.-]+$/.test(decoded)) {
      return undefined;
    }
    return `https://${decoded}`;
  } catch {
    return undefined;
  }
}

export function isHttpsDeployment(env: SecurityHeadersEnv): boolean {
  if (env.NODE_ENV !== "production") {
    return false;
  }

  if (env.FLUXORA_ENABLE_HSTS === "true") {
    return true;
  }

  const appOrigin = normalizeOrigin(env.NEXT_PUBLIC_APP_URL);
  if (appOrigin !== undefined) {
    return (
      appOrigin.startsWith("https://") &&
      !appOrigin.startsWith("https://localhost") &&
      !appOrigin.startsWith("https://127.0.0.1")
    );
  }

  const prodDomain = normalizeOrigin(env.VERCEL_PROJECT_PRODUCTION_URL);
  return prodDomain !== undefined && prodDomain.startsWith("https://");
}

function uniqueOrdered(values: readonly (string | undefined)[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    if (value !== undefined && value.length > 0 && !seen.has(value)) {
      seen.add(value);
      out.push(value);
    }
  }
  return out;
}

export function buildContentSecurityPolicy(env: SecurityHeadersEnv): string {
  const httpsDeployed = isHttpsDeployment(env);
  const clerkExplicitOrigin =
    normalizeOrigin(env.NEXT_PUBLIC_CLERK_FRONTEND_API) ??
    extractClerkOriginFromPublishableKey(env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY);

  // If an explicit Clerk FAPI origin is known, permit only that exact origin.
  // Otherwise, fall back to Clerk's narrow hosted accounts domain.
  const clerkConnectAndScriptOrigin =
    clerkExplicitOrigin ?? DEFAULT_CLERK_ACCOUNTS_ORIGIN;

  const apiOrigin =
    normalizeOrigin(env.NEXT_PUBLIC_API_URL) ??
    normalizeOrigin(env.FLUXORA_API_URL);
  const apiWsOrigin = apiOrigin ? toWebSocketOrigin(apiOrigin) : undefined;
  const explicitWsOrigin = normalizeOrigin(env.NEXT_PUBLIC_WS_URL);

  // Note on 'unsafe-inline':
  // 1) script-src: Next.js App Router emits inline hydration/Flight bootstrap
  //    scripts (__next_f) when serving static/SSR pages without per-request
  //    nonce middleware. 'unsafe-eval' is intentionally omitted in production.
  // 2) style-src: Next.js, @xyflow/react, and Clerk inject inline style tags
  //    and style attributes.
  const scriptSrc = uniqueOrdered([
    "'self'",
    "'unsafe-inline'",
    clerkConnectAndScriptOrigin,
    CLERK_TURNSTILE_ORIGIN,
  ]);

  const appOrigin = normalizeOrigin(env.NEXT_PUBLIC_APP_URL);
  const appWsOrigin = appOrigin ? toWebSocketOrigin(appOrigin) : undefined;

  const connectSrc = uniqueOrdered([
    "'self'",
    clerkConnectAndScriptOrigin,
    apiOrigin,
    apiWsOrigin,
    explicitWsOrigin,
    appWsOrigin,
    ...(!httpsDeployed
      ? [
          "http://127.0.0.1:4000",
          "http://localhost:4000",
          "ws://127.0.0.1:4000",
          "ws://localhost:4000",
        ]
      : []),
  ]);

  const directives = [
    "default-src 'self'",
    `script-src ${scriptSrc.join(" ")}`,
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' data: blob: ${CLERK_IMAGE_ORIGIN}`,
    "font-src 'self' data:",
    `connect-src ${connectSrc.join(" ")}`,
    `frame-src 'self' ${CLERK_TURNSTILE_ORIGIN}`,
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    ...(httpsDeployed ? ["upgrade-insecure-requests"] : []),
  ];

  return directives.join("; ");
}

export function buildSecurityHeaders(
  env: SecurityHeadersEnv = process.env,
): SecurityHeader[] {
  const headers: SecurityHeader[] = [
    {
      key: "Content-Security-Policy",
      value: buildContentSecurityPolicy(env),
    },
    {
      key: "X-Frame-Options",
      value: "DENY",
    },
    {
      key: "X-Content-Type-Options",
      value: "nosniff",
    },
    {
      key: "Referrer-Policy",
      value: "strict-origin-when-cross-origin",
    },
    {
      key: "Permissions-Policy",
      value: "camera=(), microphone=(), geolocation=()",
    },
  ];

  // Apply HSTS only where HTTPS deployment is guaranteed so local HTTP
  // development and local HTTP standalone verification are not broken.
  // Omit includeSubDomains and preload until the production domain topology
  // is finalized post-Step-96.
  if (isHttpsDeployment(env)) {
    headers.push({
      key: "Strict-Transport-Security",
      value: "max-age=31536000",
    });
  }

  return headers;
}
