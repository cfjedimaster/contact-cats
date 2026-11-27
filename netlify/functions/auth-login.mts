import type { Config, Context } from "@netlify/functions";
import { buildGoogleAuthUrl } from "./_lib/google.ts";
import {
  OAUTH_STATE_COOKIE,
  generateOAuthState,
  getEnv,
  getRequestOrigin,
  isSecureRequest,
} from "./_lib/session.ts";

export default async (req: Request, context: Context) => {
  const clientId = getEnv("GOOGLE_CLIENT_ID");
  const clientSecret = getEnv("GOOGLE_CLIENT_SECRET");
  const sessionSecret = getEnv("SESSION_SECRET");

  const origin = getRequestOrigin(req);

  if (!clientId || !clientSecret || !sessionSecret) {
    return Response.redirect(`${origin}/?auth_error=missing_config`, 302);
  }

  const state = generateOAuthState();
  context.cookies.set({
    name: OAUTH_STATE_COOKIE,
    value: state,
    httpOnly: true,
    sameSite: "Lax",
    secure: isSecureRequest(req),
    path: "/",
    maxAge: 600,
  });

  const redirectUri = `${origin}/api/auth/callback`;
  const authUrl = buildGoogleAuthUrl({ clientId, redirectUri, state });

  return new Response(null, {
    status: 302,
    headers: {
      location: authUrl,
      "cache-control": "no-store",
    },
  });
};

export const config: Config = {
  path: "/api/auth/login",
  method: "GET",
};
