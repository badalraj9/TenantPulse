import { Fragment, createElement, type ReactElement, type ReactNode } from 'react';
import type { Role } from '../api/types';

export const ROLES = ['OWNER', 'ADMIN', 'VIEWER'] as const;

const OPERATOR_ROLES: readonly Role[] = ['OWNER', 'ADMIN'];

function hasRole(role: Role | null | undefined, allow: readonly Role[]): boolean {
  return role != null && allow.includes(role);
}

export function isViewer(role: Role | null | undefined): boolean {
  return role === 'VIEWER';
}

export function canViewSecrets(role: Role | null | undefined): boolean {
  return hasRole(role, OPERATOR_ROLES);
}

export function canMutateSecrets(role: Role | null | undefined): boolean {
  return hasRole(role, OPERATOR_ROLES);
}

export function canManageLimits(role: Role | null | undefined): boolean {
  return hasRole(role, OPERATOR_ROLES);
}

export function canGenerateInvoice(role: Role | null | undefined): boolean {
  return hasRole(role, OPERATOR_ROLES);
}

export function canMutateWebhooks(role: Role | null | undefined): boolean {
  return hasRole(role, OPERATOR_ROLES);
}

export function canChangeRoles(role: Role | null | undefined): boolean {
  return role === 'OWNER';
}

export interface RbacGateProps {
  role: Role | null | undefined;
  allow: readonly Role[];
  fallback?: ReactNode;
  children: ReactNode;
}

export function RbacGate({
  role,
  allow,
  fallback = null,
  children,
}: RbacGateProps): ReactElement | null {
  if (hasRole(role, allow)) {
    return createElement(Fragment, null, children);
  }
  return fallback == null ? null : createElement(Fragment, null, fallback);
}
