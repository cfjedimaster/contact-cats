import type { Config, Context } from "@netlify/functions";
import { GoogleApiError, fetchAllContactsWithoutPhotos } from "./_lib/google.ts";
import { clearSessionCookie, readSessionFromContext } from "./_lib/session.ts";

export default async (req: Request, context: Context) => {
  const session = readSessionFromContext(context);
  if (!session) {
    return Response.json(
      { error: "unauthorized", message: "Please sign in with Google." },
      { status: 401, headers: { "cache-control": "no-store" } },
    );
  }

  try {
    const result = await fetchAllContactsWithoutPhotos(session.accessToken);
    return Response.json(
      {
        totalContacts: result.totalContacts,
        withoutPhotoCount: result.contacts.length,
        contacts: result.contacts,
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

    console.error("Failed to fetch contacts:", err);
    const status = err instanceof GoogleApiError ? err.status : 502;
    return Response.json(
      {
        error: "contacts_fetch_failed",
        message: err instanceof Error ? err.message : "Unable to load Google Contacts.",
      },
      { status, headers: { "cache-control": "no-store" } },
    );
  }
};

export const config: Config = {
  path: "/api/contacts",
  method: "GET",
};
