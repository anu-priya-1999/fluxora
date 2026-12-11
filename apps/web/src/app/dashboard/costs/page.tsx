import { auth } from "@clerk/nextjs/server";

import { CostDashboard } from "../../../components/costs/CostDashboard";
import { readFluxoraApiUrl } from "../../../github/env";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export default async function CostsDashboardPage() {
  const session = await auth();

  if (!session.isAuthenticated || !session.userId) {
    session.redirectToSignIn({
      returnBackUrl: "/dashboard/costs",
    });
    return null;
  }

  let apiUrl: string;
  try {
    apiUrl = readFluxoraApiUrl();
  } catch {
    return (
      <main className="p-8 max-w-xl mx-auto text-center">
        <h1 className="text-2xl font-bold mb-4">Configuration Error</h1>
        <p className="text-slate-600 mb-6">Fluxora API URL is not configured.</p>
      </main>
    );
  }

  return (
    <main className="w-full min-h-screen bg-slate-50">
      <CostDashboard apiUrl={apiUrl} />
    </main>
  );
}
