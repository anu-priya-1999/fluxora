function assertSafeRedisSegment(value: string, label: string): string {
  if (!value.trim()) {
    throw new Error(`${label} is required`);
  }
  if (/[\s:]/.test(value)) {
    throw new Error(`${label} must not contain whitespace or ':'`);
  }
  return value;
}

export function organizationRedisKey(
  organizationId: string,
  namespace: string,
  key: string,
): string {
  const safeOrg = assertSafeRedisSegment(organizationId, "organizationId");
  const safeNamespace = assertSafeRedisSegment(namespace, "namespace");
  const safeKey = assertSafeRedisSegment(key, "key");

  return `org:${safeOrg}:${safeNamespace}:${safeKey}`;
}

export function cacheKey(
  organizationId: string,
  key: string,
): string {
  return organizationRedisKey(organizationId, "cache", key);
}

export function lockKey(
  organizationId: string,
  key: string,
): string {
  return organizationRedisKey(organizationId, "lock", key);
}

export function rateLimitKey(
  organizationId: string,
  key: string,
): string {
  return organizationRedisKey(organizationId, "rate-limit", key);
}