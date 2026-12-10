import type { UserRole } from "@fluxora/shared-types";

export const ADMIN_ROLES: readonly UserRole[] = ["owner", "admin"];
export const MUTATION_ROLES: readonly UserRole[] = ["owner", "admin", "member"];
export const READ_ROLES: readonly UserRole[] = ["owner", "admin", "member", "viewer"];

export function hasAllowedRole(
  role: UserRole,
  allowedRoles: readonly UserRole[],
): boolean {
  return allowedRoles.includes(role);
}
