import type { Config, Context } from "@netlify/functions";
import { readSessionFromContext } from "./_lib/session.ts";

export default async (_req: Request, context: Context) => {
  const session = readSessionFromContext(context);
  if (!session) {
    return Response.json(
      { authenticated: false, user: null },
      {
        status: 401,
        headers: { "cache-control": "no-store" },
      },
    );
  }

  return Response.json(
    {
      authenticated: true,
      user: session.user,
      expiresAt: session.expiresAt,
    },
    {
      headers: { "cache-control": "no-store" },
    },
  );
};

export const config: Config = {
  path: "/api/auth/me",
  method: "GET",
};
