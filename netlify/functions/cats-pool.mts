import type { Config } from "@netlify/functions";
import { fetchCatPool } from "./_lib/cataas.ts";

export default async (req: Request) => {
  const url = new URL(req.url);
  const rawLimit = Number(url.searchParams.get("limit") ?? "100");
  const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(Math.trunc(rawLimit), 20), 150) : 100;

  try {
    const { cats, totalAvailable } = await fetchCatPool(limit);
    return Response.json(
      {
        cats,
        count: cats.length,
        totalAvailable,
      },
      {
        headers: {
          "cache-control": "public, max-age=300",
          "netlify-cdn-cache-control": "public, durable, max-age=3600, stale-while-revalidate=86400",
          "netlify-vary": "query=limit|bucket",
        },
      },
    );
  } catch (err) {
    console.error("Failed to fetch CATAAS pool:", err);
    return Response.json(
      {
        error: "cataas_unavailable",
        message: err instanceof Error ? err.message : "Cat as a Service is temporarily unavailable.",
      },
      {
        status: 502,
        headers: { "cache-control": "no-store" },
      },
    );
  }
};

export const config: Config = {
  path: "/api/cats/pool",
  method: "GET",
};
