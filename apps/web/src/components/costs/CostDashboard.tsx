"use client";

import { useAuth } from "@clerk/nextjs";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import type { OrganizationCostSummaryResponse } from "@fluxora/shared-types";

import { fetchOrganizationCosts } from "./costs-api";

interface CostDashboardProps {
  readonly apiUrl: string;
}

function formatUsd(value: number | null, fallbackLabel = "Unavailable"): string {
  if (value === null) {
    return fallbackLabel;
  }
  return `$${value.toFixed(4)}`;
}

function formatBytes(bytes: number): string {
  if (bytes === 0) {
    return "0 B";
  }
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  const index = Math.min(
    units.length - 1,
    Math.floor(Math.log(bytes) / Math.log(1024)),
  );
  const scaled = bytes / 1024 ** index;
  return `${scaled.toFixed(index === 0 ? 0 : 2)} ${units[index]}`;
}

function formatDuration(seconds: number): string {
  if (seconds < 60) {
    return `${seconds.toFixed(2)}s`;
  }
  const mins = Math.floor(seconds / 60);
  const rem = seconds % 60;
  return `${mins}m ${rem.toFixed(1)}s`;
}

export function CostDashboard({ apiUrl }: CostDashboardProps) {
  const { getToken } = useAuth();
  const [days, setDays] = useState<number>(30);
  const [refreshTick, setRefreshTick] = useState<number>(0);
  const [loading, setLoading] = useState<boolean>(true);
  const [data, setData] = useState<OrganizationCostSummaryResponse | null>(null);
  const [errorState, setErrorState] = useState<{
    reason: string;
    message: string;
    retryAfterSeconds?: number | undefined;
  } | null>(null);

  const triggerReload = useCallback((nextDays: number) => {
    setLoading(true);
    setErrorState(null);
    setDays(nextDays);
    setRefreshTick((t) => t + 1);
  }, []);

  useEffect(() => {
    const controller = new AbortController();

    void (async () => {
      const result = await fetchOrganizationCosts({
        apiUrl,
        getToken,
        days,
        signal: controller.signal,
      });

      if (controller.signal.aborted) {
        return;
      }

      if (result.ok) {
        setData(result.data);
        setErrorState(null);
        setLoading(false);
        return;
      }

      setData(null);
      setErrorState({
        reason: result.reason,
        message: result.message,
        retryAfterSeconds: result.retryAfterSeconds,
      });
      setLoading(false);
    })();

    return () => controller.abort();
  }, [apiUrl, days, getToken, refreshTick]);

  const isEmpty =
    data !== null &&
    data.llm.cost_status === "empty" &&
    data.compute.cost_status === "empty" &&
    data.storage.cost_status === "empty";

  return (
    <div className="max-w-6xl mx-auto px-6 py-8 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <p className="text-xs uppercase tracking-wide text-slate-500 font-semibold">
            Organization Cost Visibility
          </p>
          <h1 className="text-2xl font-bold text-slate-900">
            Usage &amp; Cost Dashboard
          </h1>
          <p className="text-sm text-slate-600 mt-1">
            <Link href="/dashboard" className="text-blue-600 hover:underline">
              &larr; Back to Dashboard
            </Link>
          </p>
        </div>

        <div className="flex items-center gap-2">
          <label htmlFor="cost-period-select" className="text-sm text-slate-700 font-medium">
            Period:
          </label>
          <select
            id="cost-period-select"
            value={days}
            onChange={(e) => triggerReload(Number(e.target.value))}
            className="rounded border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900"
          >
            <option value={7}>Last 7 days</option>
            <option value={30}>Last 30 days</option>
            <option value={90}>Last 90 days</option>
          </select>
          <button
            type="button"
            onClick={() => triggerReload(days)}
            disabled={loading}
            className="rounded bg-slate-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
          >
            Refresh
          </button>
        </div>
      </div>

      {loading && (
        <div
          role="status"
          className="rounded-lg border border-slate-200 bg-white p-6 text-sm text-slate-600"
        >
          Loading organization usage and cost summary...
        </div>
      )}

      {!loading && errorState !== null && (
        <div
          role="alert"
          className="rounded-lg border border-red-200 bg-red-50 p-6 space-y-2"
        >
          <h2 className="text-base font-semibold text-red-900">
            {errorState.reason === "forbidden"
              ? "Access Restricted"
              : errorState.reason === "rate_limited"
                ? "Rate Limit Exceeded"
                : "Unable to Load Cost Data"}
          </h2>
          <p className="text-sm text-red-800">{errorState.message}</p>
          {errorState.retryAfterSeconds !== undefined && (
            <p className="text-xs text-red-700">
              Retry after {errorState.retryAfterSeconds} seconds.
            </p>
          )}
          <button
            type="button"
            onClick={() => triggerReload(days)}
            className="mt-2 rounded bg-red-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-red-800"
          >
            Retry
          </button>
        </div>
      )}

      {!loading && data !== null && (
        <>
          {data.totals.has_unavailable_costs && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
              <strong>Partial / Unavailable Cost Notice:</strong> Some usage records use
              unpriced models or unconfigured infrastructure rates. Unavailable costs are
              explicitly marked as <em>Unavailable</em> and are never treated as $0.00.
            </div>
          )}

          {isEmpty ? (
            <div className="rounded-lg border border-slate-200 bg-white p-8 text-center space-y-2">
              <h2 className="text-lg font-semibold text-slate-900">
                No usage recorded in this period
              </h2>
              <p className="text-sm text-slate-600">
                No AI analyses, repository analysis runs, or snapshots were recorded for the
                selected {data.period.days}-day window.
              </p>
            </div>
          ) : (
            <>
              <section className="grid grid-cols-1 md:grid-cols-4 gap-4">
                <div className="rounded-lg border border-slate-200 bg-white p-4 space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold uppercase text-slate-500">
                      LLM Spend
                    </span>
                    <span className="text-xs rounded px-2 py-0.5 bg-blue-50 text-blue-700">
                      {data.llm.cost_status}
                    </span>
                  </div>
                  <p className="text-2xl font-bold text-slate-900">
                    {formatUsd(data.llm.total_cost_usd)}
                  </p>
                  <p className="text-xs text-slate-600">
                    {data.llm.request_count} requests &middot;{" "}
                    {data.llm.total_tokens.toLocaleString()} tokens
                  </p>
                  {data.llm.unpriced_request_count > 0 && (
                    <p className="text-xs text-amber-700">
                      {data.llm.unpriced_request_count} unpriced request(s)
                    </p>
                  )}
                </div>

                <div className="rounded-lg border border-slate-200 bg-white p-4 space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold uppercase text-slate-500">
                      Analysis Compute
                    </span>
                    <span className="text-xs rounded px-2 py-0.5 bg-slate-100 text-slate-700">
                      {data.compute.cost_status}
                    </span>
                  </div>
                  <p className="text-2xl font-bold text-slate-900">
                    {formatUsd(data.compute.estimated_cost_usd, "Rate unconfigured")}
                  </p>
                  <p className="text-xs text-slate-600">
                    {data.compute.analysis_run_count} runs &middot;{" "}
                    {formatDuration(data.compute.total_duration_seconds)}
                  </p>
                </div>

                <div className="rounded-lg border border-slate-200 bg-white p-4 space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold uppercase text-slate-500">
                      Snapshot Storage
                    </span>
                    <span className="text-xs rounded px-2 py-0.5 bg-slate-100 text-slate-700">
                      {data.storage.cost_status}
                    </span>
                  </div>
                  <p className="text-2xl font-bold text-slate-900">
                    {formatUsd(
                      data.storage.estimated_period_cost_usd,
                      "Rate unconfigured",
                    )}
                  </p>
                  <p className="text-xs text-slate-600">
                    {data.storage.total_snapshot_count} snapshots &middot;{" "}
                    {formatBytes(data.storage.total_stored_bytes)}
                  </p>
                </div>

                <div className="rounded-lg border border-slate-200 bg-white p-4 space-y-1">
                  <span className="text-xs font-semibold uppercase text-slate-500">
                    Combined Known Cost
                  </span>
                  <p className="text-2xl font-bold text-slate-900">
                    {formatUsd(data.totals.combined_known_cost_usd)}
                  </p>
                  <p className="text-xs text-slate-600">
                    Measured LLM + estimated infra
                  </p>
                </div>
              </section>

              <section className="grid grid-cols-1 md:grid-cols-2 gap-6">
                <div className="rounded-lg border border-slate-200 bg-white p-4">
                  <h2 className="text-base font-semibold text-slate-900 mb-3">
                    LLM Breakdown by Model
                  </h2>
                  {data.llm.by_model.length === 0 ? (
                    <p className="text-sm text-slate-500">No LLM calls in period.</p>
                  ) : (
                    <table className="w-full text-sm text-left">
                      <thead>
                        <tr className="border-b border-slate-200 text-xs text-slate-500">
                          <th className="py-2">Model</th>
                          <th className="py-2">Requests</th>
                          <th className="py-2">Tokens</th>
                          <th className="py-2">Status</th>
                          <th className="py-2 text-right">Cost</th>
                        </tr>
                      </thead>
                      <tbody>
                        {data.llm.by_model.map((row) => (
                          <tr key={row.model} className="border-b border-slate-100">
                            <td className="py-2 font-mono text-xs">{row.model}</td>
                            <td className="py-2">{row.request_count}</td>
                            <td className="py-2">{row.total_tokens.toLocaleString()}</td>
                            <td className="py-2">{row.cost_status}</td>
                            <td className="py-2 text-right">{formatUsd(row.cost_usd)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>

                <div className="rounded-lg border border-slate-200 bg-white p-4">
                  <h2 className="text-base font-semibold text-slate-900 mb-3">
                    LLM Breakdown by Task
                  </h2>
                  {data.llm.by_task.length === 0 ? (
                    <p className="text-sm text-slate-500">No LLM tasks in period.</p>
                  ) : (
                    <table className="w-full text-sm text-left">
                      <thead>
                        <tr className="border-b border-slate-200 text-xs text-slate-500">
                          <th className="py-2">Task</th>
                          <th className="py-2">Requests</th>
                          <th className="py-2">Tokens</th>
                          <th className="py-2">Status</th>
                          <th className="py-2 text-right">Cost</th>
                        </tr>
                      </thead>
                      <tbody>
                        {data.llm.by_task.map((row) => (
                          <tr key={row.task_type} className="border-b border-slate-100">
                            <td className="py-2 font-mono text-xs">{row.task_type}</td>
                            <td className="py-2">{row.request_count}</td>
                            <td className="py-2">{row.total_tokens.toLocaleString()}</td>
                            <td className="py-2">{row.cost_status}</td>
                            <td className="py-2 text-right">{formatUsd(row.cost_usd)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              </section>

              <section className="rounded-lg border border-slate-200 bg-white p-4">
                <h2 className="text-base font-semibold text-slate-900 mb-3">
                  Daily Usage &amp; Cost Breakdown
                </h2>
                <div className="overflow-x-auto">
                  <table className="w-full text-sm text-left">
                    <thead>
                      <tr className="border-b border-slate-200 text-xs text-slate-500">
                        <th className="py-2">Date (UTC)</th>
                        <th className="py-2">LLM Reqs</th>
                        <th className="py-2">LLM Tokens</th>
                        <th className="py-2">LLM Cost</th>
                        <th className="py-2">Compute Runs</th>
                        <th className="py-2">Compute Time</th>
                        <th className="py-2">Snapshots Added</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.daily.map((day) => (
                        <tr key={day.date} className="border-b border-slate-100">
                          <td className="py-1.5 font-mono text-xs">{day.date}</td>
                          <td className="py-1.5">{day.llm_requests}</td>
                          <td className="py-1.5">{day.llm_tokens.toLocaleString()}</td>
                          <td className="py-1.5">
                            {day.llm_requests === 0
                              ? "$0.0000"
                              : formatUsd(day.llm_cost_usd)}
                          </td>
                          <td className="py-1.5">{day.compute_runs}</td>
                          <td className="py-1.5">
                            {formatDuration(day.compute_seconds)}
                          </td>
                          <td className="py-1.5">
                            {day.snapshots_added} ({formatBytes(day.snapshot_bytes_added)})
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            </>
          )}

          <p className="text-xs text-slate-500">{data.totals.disclaimer}</p>
        </>
      )}
    </div>
  );
}
