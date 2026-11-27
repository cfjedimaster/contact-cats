import type { Config, Context } from "@netlify/functions";
import { fetchSquareCatBase64, isValidCatId } from "./_lib/cataas.ts";
import { GoogleApiError, isValidResourceName, updateContactPhoto } from "./_lib/google.ts";
import { clearSessionCookie, readSessionFromContext } from "./_lib/session.ts";

export default async (req: Request, context: Context) => {
  const session = readSessionFromContext(context);
  if (!session) {
    return Response.json(
      { error: "unauthorized", message: "Please sign in with Google." },
      { status: 401, headers: { "cache-control": "no-store" } },
    );
  }

  let body: { resourceName?: string; catId?: string };
  try {
    body = (await req.json()) as { resourceName?: string; catId?: string };
  } catch {
    return Response.json(
      { error: "invalid_json", message: "Request body must be valid JSON." },
      { status: 400, headers: { "cache-control": "no-store" } },
    );
  }

  const resourceName = typeof body.resourceName === "string" ? body.resourceName.trim() : "";
  const catId = typeof body.catId === "string" ? body.catId.trim() : "";

  if (!isValidResourceName(resourceName)) {
    return Response.json(
      { error: "invalid_resource_name", message: "Invalid Google Contact resourceName." },
      { status: 400, headers: { "cache-control": "no-store" } },
    );
  }

  if (!isValidCatId(catId)) {
    return Response.json(
      { error: "invalid_cat_id", message: "Invalid CATAAS catId." },
      { status: 400, headers: { "cache-control": "no-store" } },
    );
  }

  try {
    const { base64 } = await fetchSquareCatBase64(catId);
    const { photoUrl } = await updateContactPhoto(session.accessToken, resourceName, base64);

    return Response.json(
      {
        ok: true,
        resourceName,
        catId,
        photoUrl: photoUrl ?? null,
      },
      {
        headers: { "cache-control": "no-store" },
      },
    );
  } catch (err) {
    if (err instanceof GoogleApiError && err.status === 401) {
      clearSessionCookie(req, context);
      return Response.json(
        { error: "session_expired", message: "Your Google session expired. Please sign in again." },
        { status: 401, headers: { "cache-control": "no-store" } },
      );
    }

    console.error("Failed to save contact photo:", err);
    const status = err instanceof GoogleApiError ? err.status : 502;
    return Response.json(
      {
        error: "photo_save_failed",
        message: err instanceof Error ? err.message : "Could not save cat photo to Google Contacts.",
      },
      { status, headers: { "cache-control": "no-store" } },
    );
  }
};

export const config: Config = {
  path: "/api/contacts/photo",
  method: "POST",
};
