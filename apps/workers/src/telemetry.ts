import {
  createOpenTelemetrySdk,
  loadObservabilityConfig,
  shutdownOpenTelemetrySdk,
  type ObservabilityConfig,
} from "@fluxora/observability";

import { loadRootEnv } from "./env.ts";

export interface WorkerTelemetryController {
  readonly config: ObservabilityConfig;
  shutdown: () => Promise<void>;
}

/**
 * Loads worker environment configuration, initializes the shared OpenTelemetry
 * SDK for `@fluxora/workers`, and returns an idempotent shutdown controller.
 */
export function startWorkerTelemetry(
  defaultServiceName = "@fluxora/workers",
): WorkerTelemetryController {
  loadRootEnv();

  const config = loadObservabilityConfig(defaultServiceName);
  const sdk = createOpenTelemetrySdk(config);

  sdk.start();

  console.log(
    `[observability] OpenTelemetry started for ${config.serviceName}`,
  );

  let shutdownPromise: Promise<void> | undefined;

  return {
    config,
    shutdown: () => {
      shutdownPromise ??= shutdownOpenTelemetrySdk(sdk);
      return shutdownPromise;
    },
  };
}

const defaultTelemetry = startWorkerTelemetry("@fluxora/workers");

export async function shutdownTelemetry(): Promise<void> {
  await defaultTelemetry.shutdown();
}
