export {
  DEFAULT_READ_REPLICA_CONNECTION_TIMEOUT_MS,
  DEFAULT_READ_REPLICA_IDLE_TIMEOUT_MS,
  DEFAULT_READ_REPLICA_MAX_POOL_SIZE,
  getDatabaseUrl,
  getExpectedWorkerDatabaseRole,
  getMigratorDatabaseUrl,
  getReadReplicaConnectionTimeoutMs,
  getReadReplicaDatabaseUrl,
  getReadReplicaIdleTimeoutMs,
  getReadReplicaPoolMax,
  getWorkerDatabaseUrl,
  getWorkerPoolDatabaseUrl,
  LEGACY_SHARED_WORKER_ROLE,
  MAX_READ_REPLICA_MAX_POOL_SIZE,
  MIN_READ_REPLICA_MAX_POOL_SIZE,
  PostgresTlsConfigurationError,
  resolvePostgresSslOptions,
  verifyWorkerDatabaseIdentity,
  WORKER_POOL_DATABASE_ROLES,
  WORKER_POOL_DATABASE_URL_ENV,
  WORKER_POOL_NAMES,
  type DatabaseUrlFallbackOptions,
  type PostgresSslConfig,
  type VerifiedWorkerDatabaseIdentity,
  type WorkerPoolDatabaseUrlOptions,
  type WorkerPoolName,
} from "./config.ts";
export { loadRootEnvFile } from "./cli/env.ts";
export {
  assertPrimaryPool,
  checkReadReplicaHealth,
  closePool,
  configurePool,
  configureReadReplicaPool,
  createPool,
  createReadReplicaPool,
  DEFAULT_REPLICA_HEALTH_MONITOR_INTERVAL_MS,
  DEFAULT_REPLICA_HEALTH_MONITOR_TIMEOUT_MS,
  getConfiguredPoolUrl,
  getConfiguredReadReplicaPoolUrl,
  getPool,
  getReadReplicaPool,
  hasReadReplicaPool,
  ReplicaWriteForbiddenError,
  startReadReplicaHealthMonitor,
  stopReadReplicaHealthMonitor,
  type ReadReplicaHealthMonitorHandle,
  type ReadReplicaHealthMonitorOptions,
  type ReadReplicaHealthStatus,
} from "./pool.ts";
export {
  DATABASE_ROLE_ENV,
  localDatabaseRole,
  localReadReplicaDatabaseRole,
  READ_REPLICA_DATABASE_ROLE_ENV,
  setTenantOnClient,
  TENANT_SESSION_VARIABLE,
  withTenant,
  withTenantReadOnly,
  type TenantOptions,
  type TenantReadOnlyOptions,
  type TenantScopedCallback,
} from "./tenant.ts";
export {
  isTransientReplicaError,
  withRoutedTenantRead,
  type QueryRoutingOptions,
  type QueryTarget,
  type ReadConsistency,
  type RoutedQueryResult,
} from "./routing.ts";
export { runMigrations, type RunMigrationsResult } from "./migrate/runner.ts";
export {
  createOrganization,
  getOrganizationById,
} from "./repositories/organization.ts";
export {
  createUser,
  getUserById,
  listUsersInOrganization,
  UserNotFoundError,
  provisionGithubUser,
} from "./repositories/user.ts";
export {
  GithubInstallationAccountMismatchError,
  GithubInstallationConflictError,
  GithubInstallationValidationError,
  getGithubInstallationByInstallationId,
  getGithubInstallationByOrganizationId,
  planGithubInstallationWrite,
  saveGithubInstallation,
  saveGithubInstallationTx,
  type InstallationWritePlan,
  type SaveGithubInstallationInput,
  type SaveGithubInstallationResult,
} from "./repositories/github-installation.ts";
export {
  RepositoryConflictError,
  RepositoryValidationError,
  createRepository,
  createRepositoryTx,
  getRepositoryByGithubRepoId,
  getRepositoryByGithubRepoIdTx,
  getRepositoryById,
  listRepositories,
  updateRepository,
  updateRepositoryTx,
  type CreateRepositoryInput,
  type UpdateRepositoryInput,
} from "./repositories/repository.ts";
export {
  RepositorySnapshotImmutableError,
  RepositorySnapshotValidationError,
  createRepositorySnapshot,
  createRepositorySnapshotAndEnqueueAnalysis,
  getRepositorySnapshotById,
  listRepositorySnapshots,
  type CreateRepositorySnapshotInput,
} from "./repositories/repository-snapshot.ts";
export {
  CommitConflictError,
  CommitValidationError,
  createCommit,
  getCommitById,
  listCommits,
  type CreateCommitInput,
} from "./repositories/commit.ts";
export {
  createEvent,
  createEventClient,
  getEventById,
  listEvents,
} from "./repositories/event.ts";
/** Workspace package identifier. */
export const packageName = "@fluxora/db" as const;
export * from "./repositories/job.ts";
export * from "./repositories/cost.ts";
export * from "./repositories/graph.ts";
export * from "./repositories/graph-diff.ts";
export * from "./repositories/pull-request.ts";
export * from "./repositories/impact-analysis-engine.ts";
export * from "./repositories/impact-analysis.ts";
export * from "./repositories/simulation.ts";
export * from "./repositories/audit-log.ts";
export * from "./repositories/simulation-rules.ts";
export * from "./repositories/simulation-engine.ts";
export * from "./repositories/simulation-circuit-breaker.ts";
export * from "./repositories/simulation-telemetry.ts";
export * from "./repositories/ai-analysis.ts";
export * from "./repositories/telemetry.ts";
export * from "./repositories/telemetry-correlation.ts";
export * from "./repositories/runtime-enrichment.ts";
export * from "./repositories/outbox-replay.ts";
export * from "./repositories/broker-auth.ts";
export {
  DEFAULT_JOB_QUEUE_MONITOR_INTERVAL_MS,
  DEFAULT_JOB_QUEUE_MONITOR_TIMEOUT_MS,
  getJobQueueMetrics,
  startJobQueueMonitor,
  stopJobQueueMonitor,
  type JobQueueMetricRow,
  type JobQueueMonitorHandle,
  type JobQueueMonitorOptions,
} from "./queue-monitor.ts";

