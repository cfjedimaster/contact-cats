import type { Config, Context } from "@netlify/functions";
import { clearSessionCookie } from "./_lib/session.ts";

export default async (req: Request, context: Context) => {
  clearSessionCookie(req, context);
  return Response.json(
    { ok: true },
    {
      headers: { "cache-control": "no-store" },
    },
  );
};

export const config: Config = {
  path: "/api/auth/logout",
  method: "POST",
};
