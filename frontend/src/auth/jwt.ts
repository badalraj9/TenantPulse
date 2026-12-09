import type { JwtClaims, Role } from '../api/types';

const VALID_ROLES: ReadonlySet<string> = new Set<Role>(['OWNER', 'ADMIN', 'VIEWER']);

function decodeBase64Url(segment: string): string {
  const stripped = segment.replace(/=+$/, '');
  if (!stripped || stripped.length % 4 === 1 || !/^[A-Za-z0-9_-]+$/.test(stripped)) {
    throw new Error('Invalid JWT segment encoding');
  }
  const base64 = stripped.replace(/-/g, '+').replace(/_/g, '/');
  const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), '=');
  const binary = atob(padded);
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

export function decodeJwtClaims(token: string): JwtClaims {
  if (typeof token !== 'string' || !token.trim()) {
    throw new Error('Invalid JWT token');
  }

  const parts = token.split('.');
  if (parts.length !== 3) {
    throw new Error('Malformed JWT structure');
  }

  const headerSegment = parts[0];
  const payloadSegment = parts[1];
  const signatureSegment = parts[2];
  if (!headerSegment || !payloadSegment || !signatureSegment) {
    throw new Error('Malformed JWT segment');
  }

  let parsed: unknown;
  try {
    const json = decodeBase64Url(payloadSegment);
    parsed = JSON.parse(json);
  } catch {
    throw new Error('Malformed JWT payload');
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('Invalid JWT claims payload');
  }

  const record = parsed as Record<string, unknown>;
  const { sub, tenant_id, role, iat, exp } = record;

  if (typeof sub !== 'string' || sub.trim().length === 0) {
    throw new Error('Invalid JWT sub claim');
  }
  if (typeof tenant_id !== 'string' || tenant_id.trim().length === 0) {
    throw new Error('Invalid JWT tenant_id claim');
  }
  if (typeof role !== 'string' || !VALID_ROLES.has(role)) {
    throw new Error('Invalid JWT role claim');
  }
  if (typeof exp !== 'number' || !Number.isFinite(exp)) {
    throw new Error('Invalid JWT exp claim');
  }

  const normalizedIat = iat === undefined ? 0 : iat;
  if (typeof normalizedIat !== 'number' || !Number.isFinite(normalizedIat)) {
    throw new Error('Invalid JWT iat claim');
  }

  return {
    sub,
    tenant_id,
    role: role as Role,
    iat: normalizedIat,
    exp,
  };
}

export function isTokenExpired(
  claims: JwtClaims,
  nowEpochSec: number = Math.floor(Date.now() / 1000),
): boolean {
  if (!Number.isFinite(claims.exp)) {
    return true;
  }
  return claims.exp <= nowEpochSec;
}
