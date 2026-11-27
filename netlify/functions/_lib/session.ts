import crypto from "node:crypto";
import type { Context } from "@netlify/functions";

export const SESSION_COOKIE = "cc_session";
export const OAUTH_STATE_COOKIE = "cc_oauth_state";

export interface SessionUser {
  name: string;
  email: string;
  picture: string;
}

export interface SessionPayload {
  accessToken: string;
  expiresAt: number;
  user: SessionUser;
}

export function getEnv(name: string): string | undefined {
  const netlifyGlobal = (globalThis as { Netlify?: { env?: { get(key: string): string | undefined } } }).Netlify;
  return netlifyGlobal?.env?.get(name) ?? process.env[name];
}

export function requireEnv(name: string): string {
  const value = getEnv(name);
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

function deriveKey(secret: string): Buffer {
  return crypto.createHash("sha256").update(secret).digest();
}

export function encryptValue(plaintext: string, secret: string): string {
  const key = deriveKey(secret);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString("base64url")}.${tag.toString("base64url")}.${encrypted.toString("base64url")}`;
}

export function decryptValue(token: string, secret: string): string | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  try {
    const [ivB64, tagB64, dataB64] = parts;
    const iv = Buffer.from(ivB64, "base64url");
    const tag = Buffer.from(tagB64, "base64url");
    const encrypted = Buffer.from(dataB64, "base64url");
    if (iv.length !== 12 || tag.length !== 16) return null;

    const key = deriveKey(secret);
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);
    return decrypted.toString("utf8");
  } catch {
    return null;
  }
}

export function encryptSession(payload: SessionPayload, secret: string): string {
  return encryptValue(JSON.stringify(payload), secret);
}

export function decryptSession(token: string, secret: string, now = Date.now()): SessionPayload | null {
  const raw = decryptValue(token, secret);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<SessionPayload>;
    if (
      typeof parsed.accessToken !== "string" ||
      typeof parsed.expiresAt !== "number" ||
      !parsed.user ||
      typeof parsed.user.email !== "string"
    ) {
      return null;
    }
    if (now >= parsed.expiresAt) {
      return null;
    }
    return parsed as SessionPayload;
  } catch {
    return null;
  }
}

export function isSecureRequest(req: Request): boolean {
  const forwardedProto = req.headers.get("x-forwarded-proto");
  if (forwardedProto) {
    return forwardedProto.split(",")[0].trim() === "https";
  }
  return new URL(req.url).protocol === "https:";
}

export function getRequestOrigin(req: Request): string {
  const url = new URL(req.url);
  const forwardedProto = req.headers.get("x-forwarded-proto")?.split(",")[0].trim();
  const host = req.headers.get("x-forwarded-host")?.split(",")[0].trim() ?? req.headers.get("host");
  if (host) {
    const proto = forwardedProto ?? url.protocol.replace(":", "");
    return `${proto}://${host}`;
  }
  return url.origin;
}

export function readSessionFromContext(context: Context): SessionPayload | null {
  const cookieVal = context.cookies.get(SESSION_COOKIE);
  if (!cookieVal) return null;
  const secret = getEnv("SESSION_SECRET");
  if (!secret) return null;
  return decryptSession(cookieVal, secret);
}

export function writeSessionCookie(req: Request, context: Context, payload: SessionPayload): void {
  const secret = requireEnv("SESSION_SECRET");
  const encrypted = encryptSession(payload, secret);
  const maxAgeSeconds = Math.max(60, Math.floor((payload.expiresAt - Date.now()) / 1000));
  context.cookies.set({
    name: SESSION_COOKIE,
    value: encrypted,
    httpOnly: true,
    sameSite: "Lax",
    secure: isSecureRequest(req),
    path: "/",
    maxAge: maxAgeSeconds,
  });
}

export function clearSessionCookie(req: Request, context: Context): void {
  context.cookies.set({
    name: SESSION_COOKIE,
    value: "",
    httpOnly: true,
    sameSite: "Lax",
    secure: isSecureRequest(req),
    path: "/",
    maxAge: 0,
  });
}

export function generateOAuthState(): string {
  return crypto.randomBytes(24).toString("base64url");
}
