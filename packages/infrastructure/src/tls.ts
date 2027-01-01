import { ProductionSecurityError } from "./kms/types.ts";

/**
 * Fails closed when `NODE_TLS_REJECT_UNAUTHORIZED=0` is set in `NODE_ENV=production`.
 * Must be invoked at shared runtime bootstrap boundaries before any network client initializes.
 */
export function assertProductionTlsEnabled(
  env: NodeJS.ProcessEnv = process.env,
): void {
  const isProduction = env.NODE_ENV?.trim().toLowerCase() === "production";
  if (isProduction && env.NODE_TLS_REJECT_UNAUTHORIZED?.trim() === "0") {
    throw new ProductionSecurityError(
      "NODE_TLS_REJECT_UNAUTHORIZED=0 is prohibited in NODE_ENV=production.",
    );
  }
}
