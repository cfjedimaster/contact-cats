import type { Config, Context } from "@netlify/functions";
import { CataasHttpError, fetchSquareCatImage, isValidCatId } from "./_lib/cataas.ts";

export default async (_req: Request, context: Context) => {
  const catId = (context.params.id ?? "").trim();
  if (!isValidCatId(catId)) {
    return Response.json(
      { error: "invalid_cat_id", message: "Invalid CATAAS catId." },
      { status: 400, headers: { "cache-control": "no-store" } },
    );
  }

  try {
    const { data, contentType } = await fetchSquareCatImage(catId);
    return new Response(data, {
      status: 200,
      headers: {
        "content-type": contentType,
        "x-content-type-options": "nosniff",
        // CATAAS returns Cache-Control: no-store; override so browsers and Netlify CDN cache by immutable ID
        "cache-control": "public, max-age=86400, immutable",
        "netlify-cdn-cache-control": "public, durable, max-age=604800, stale-while-revalidate=86400",
      },
    });
  } catch (err) {
    console.error(`Failed to proxy CATAAS image ${catId}:`, err);
    const status = err instanceof CataasHttpError && err.status === 404 ? 404 : 502;
    return Response.json(
      {
        error: "cat_image_unavailable",
        message: err instanceof Error ? err.message : "Could not load cat image from CATAAS.",
      },
      {
        status,
        headers: { "cache-control": "no-store" },
      },
    );
  }
};

export const config: Config = {
  path: "/api/cats/image/:id",
  method: "GET",
};
