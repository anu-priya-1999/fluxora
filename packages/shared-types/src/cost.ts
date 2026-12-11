export const COST_DASHBOARD_PATH = "/api/v1/costs" as const;

export type CostStatus = "measured" | "estimated" | "partial" | "unavailable" | "empty";

export interface CostModelBreakdownItem {
  readonly model: string;
  readonly request_count: number;
  readonly priced_request_count: number;
  readonly unpriced_request_count: number;
  readonly total_tokens: number;
  readonly input_tokens: number | null;
  readonly output_tokens: number | null;
  readonly cost_usd: number | null;
  readonly cost_status: "measured" | "partial" | "unavailable";
}

export interface CostTaskBreakdownItem {
  readonly task_type: "impact_analysis" | "simulation" | "chat_query";
  readonly request_count: number;
  readonly priced_request_count: number;
  readonly unpriced_request_count: number;
  readonly total_tokens: number;
  readonly cost_usd: number | null;
  readonly cost_status: "measured" | "partial" | "unavailable";
}

export interface DailyCostBreakdownItem {
  readonly date: string;
  readonly llm_cost_usd: number | null;
  readonly llm_tokens: number;
  readonly llm_requests: number;
  readonly llm_unpriced_requests: number;
  readonly compute_seconds: number;
  readonly compute_runs: number;
  readonly estimated_compute_cost_usd: number | null;
  readonly snapshot_bytes_added: number;
  readonly snapshots_added: number;
}

export interface OrganizationCostSummaryResponse {
  readonly organization_id: string;
  readonly period: {
    readonly from: string;
    readonly to: string;
    readonly days: number;
  };
  readonly currency: "USD";
  readonly rates: {
    readonly compute_usd_per_second: number | null;
    readonly storage_usd_per_gib_month: number | null;
    readonly llm_pricing_source: "DefaultModelPricingRegistry";
  };
  readonly llm: {
    readonly total_cost_usd: number | null;
    readonly cost_status: "measured" | "partial" | "unavailable" | "empty";
    readonly request_count: number;
    readonly priced_request_count: number;
    readonly unpriced_request_count: number;
    readonly total_tokens: number;
    readonly input_tokens: number | null;
    readonly output_tokens: number | null;
    readonly by_model: readonly CostModelBreakdownItem[];
    readonly by_task: readonly CostTaskBreakdownItem[];
  };
  readonly compute: {
    readonly analysis_run_count: number;
    readonly measured_run_count: number;
    readonly unmeasured_run_count: number;
    readonly total_duration_seconds: number;
    readonly estimated_cost_usd: number | null;
    readonly cost_status: "estimated" | "unavailable" | "empty";
  };
  readonly storage: {
    readonly total_snapshot_count: number;
    readonly total_stored_bytes: number;
    readonly period_snapshot_count: number;
    readonly period_stored_bytes: number;
    readonly estimated_monthly_cost_usd: number | null;
    readonly estimated_period_cost_usd: number | null;
    readonly cost_status: "estimated" | "unavailable" | "empty";
  };
  readonly daily: readonly DailyCostBreakdownItem[];
  readonly totals: {
    readonly measured_llm_cost_usd: number | null;
    readonly estimated_infrastructure_cost_usd: number | null;
    readonly combined_known_cost_usd: number | null;
    readonly has_unavailable_costs: boolean;
    readonly disclaimer: string;
  };
}
