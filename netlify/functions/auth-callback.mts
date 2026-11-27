import type { Config, Context } from "@netlify/functions";
import { exchangeCodeForToken, fetchGoogleUserInfo } from "./_lib/google.ts";
import {
  OAUTH_STATE_COOKIE,
  getRequestOrigin,
  isSecureRequest,
  requireEnv,
  writeSessionCookie,
} from "./_lib/session.ts";

export default async (req: Request, context: Context) => {
  const origin = getRequestOrigin(req);
  const url = new URL(req.url);

  const error = url.searchParams.get("error");
  if (error) {
    return Response.redirect(`${origin}/?auth_error=${encodeURIComponent(error)}`, 302);
  }

  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const expectedState = context.cookies.get(OAUTH_STATE_COOKIE);

  // Clear one-time state cookie immediately
  context.cookies.set({
    name: OAUTH_STATE_COOKIE,
    value: "",
    httpOnly: true,
    sameSite: "Lax",
    secure: isSecureRequest(req),
    path: "/",
    maxAge: 0,
  });

  if (!code || !state || !expectedState || state !== expectedState) {
    return Response.redirect(`${origin}/?auth_error=invalid_state`, 302);
  }

  try {
    const clientId = requireEnv("GOOGLE_CLIENT_ID");
    const clientSecret = requireEnv("GOOGLE_CLIENT_SECRET");
    const redirectUri = `${origin}/api/auth/callback`;

    const { accessToken, expiresIn } = await exchangeCodeForToken({
      code,
      clientId,
      clientSecret,
      redirectUri,
    });

    const user = await fetchGoogleUserInfo(accessToken);
    const expiresAt = Date.now() + Math.max(expiresIn - 60, 60) * 1000;

    writeSessionCookie(req, context, {
      accessToken,
      expiresAt,
      user,
    });

    return new Response(null, {
      status: 302,
      headers: {
        location: `${origin}/`,
        "cache-control": "no-store",
      },
    });
  } catch (err) {
    console.error("OAuth callback error:", err);
    return Response.redirect(`${origin}/?auth_error=callback_failed`, 302);
  }
};

export const config: Config = {
  path: "/api/auth/callback",
  method: "GET",
};
