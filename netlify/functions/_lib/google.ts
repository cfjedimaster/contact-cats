import type { SessionUser } from "./session.ts";

const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const GOOGLE_USERINFO_URL = "https://www.googleapis.com/oauth2/v3/userinfo";
const PEOPLE_API_BASE = "https://people.googleapis.com/v1";

export const GOOGLE_SCOPES = [
  "openid",
  "profile",
  "email",
  "https://www.googleapis.com/auth/contacts",
];

export class GoogleApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "GoogleApiError";
    this.status = status;
  }
}

export interface GooglePersonPhoto {
  url?: string;
  default?: boolean;
  metadata?: {
    primary?: boolean;
    source?: { type?: string };
  };
}

export interface GooglePerson {
  resourceName?: string;
  etag?: string;
  names?: Array<{ displayName?: string; givenName?: string; familyName?: string }>;
  emailAddresses?: Array<{ value?: string }>;
  phoneNumbers?: Array<{ value?: string }>;
  organizations?: Array<{ name?: string; title?: string }>;
  photos?: GooglePersonPhoto[];
}

export interface NormalizedContact {
  resourceName: string;
  displayName: string;
  subtitle: string;
  email: string;
  phone: string;
  organization: string;
  searchText: string;
}

const RESOURCE_NAME_RE = /^people\/[a-zA-Z0-9_-]+$/;

export function isValidResourceName(resourceName: string): boolean {
  return RESOURCE_NAME_RE.test(resourceName);
}

export function buildGoogleAuthUrl(params: {
  clientId: string;
  redirectUri: string;
  state: string;
}): string {
  const url = new URL(GOOGLE_AUTH_URL);
  url.searchParams.set("client_id", params.clientId);
  url.searchParams.set("redirect_uri", params.redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", GOOGLE_SCOPES.join(" "));
  url.searchParams.set("access_type", "online");
  url.searchParams.set("prompt", "select_account");
  url.searchParams.set("state", params.state);
  return url.toString();
}

export async function exchangeCodeForToken(params: {
  code: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}): Promise<{ accessToken: string; expiresIn: number }> {
  const body = new URLSearchParams({
    code: params.code,
    client_id: params.clientId,
    client_secret: params.clientSecret,
    redirect_uri: params.redirectUri,
    grant_type: "authorization_code",
  });

  const res = await fetch(GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body,
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new GoogleApiError(res.status, `Failed to exchange OAuth code (${res.status}): ${errText}`);
  }

  const data = (await res.json()) as { access_token?: string; expires_in?: number };
  if (!data.access_token) {
    throw new GoogleApiError(502, "Google token response did not include an access_token");
  }

  return {
    accessToken: data.access_token,
    expiresIn: typeof data.expires_in === "number" ? data.expires_in : 3600,
  };
}

export async function fetchGoogleUserInfo(accessToken: string): Promise<SessionUser> {
  const res = await fetch(GOOGLE_USERINFO_URL, {
    headers: { authorization: `Bearer ${accessToken}` },
  });

  if (!res.ok) {
    throw new GoogleApiError(res.status, `Failed to fetch Google user profile (${res.status})`);
  }

  const data = (await res.json()) as { name?: string; email?: string; picture?: string };
  return {
    name: data.name ?? data.email ?? "Google User",
    email: data.email ?? "",
    picture: data.picture ?? "",
  };
}

export function hasRealPhoto(person: GooglePerson): boolean {
  if (!person.photos || person.photos.length === 0) {
    return false;
  }
  return person.photos.some((photo) => photo.default !== true);
}

export function normalizeContact(person: GooglePerson): NormalizedContact | null {
  const resourceName = person.resourceName?.trim();
  if (!resourceName || !isValidResourceName(resourceName)) {
    return null;
  }

  const name = person.names?.[0]?.displayName?.trim() ?? "";
  const email = person.emailAddresses?.[0]?.value?.trim() ?? "";
  const phone = person.phoneNumbers?.[0]?.value?.trim() ?? "";
  const orgName = person.organizations?.[0]?.name?.trim() ?? "";
  const orgTitle = person.organizations?.[0]?.title?.trim() ?? "";
  const organization = [orgTitle, orgName].filter(Boolean).join(" · ");

  // Skip completely blank ghost contacts with no identifying fields
  if (!name && !email && !phone && !orgName) {
    return null;
  }

  const displayName = name || email || orgName || phone;
  const subtitleCandidates = [email, organization, phone].filter(
    (candidate) => candidate && candidate !== displayName,
  );
  const subtitle = subtitleCandidates[0] ?? "No additional details";

  const searchText = [displayName, email, phone, organization]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();

  return {
    resourceName,
    displayName,
    subtitle,
    email,
    phone,
    organization,
    searchText,
  };
}

export function filterContactsWithoutPhotos(connections: GooglePerson[]): NormalizedContact[] {
  const results: NormalizedContact[] = [];
  for (const person of connections) {
    if (hasRealPhoto(person)) continue;
    const normalized = normalizeContact(person);
    if (normalized) {
      results.push(normalized);
    }
  }

  results.sort((a, b) => a.displayName.localeCompare(b.displayName, undefined, { sensitivity: "base" }));
  return results;
}

export async function fetchAllContactsWithoutPhotos(accessToken: string): Promise<{
  totalContacts: number;
  contacts: NormalizedContact[];
}> {
  const allConnections: GooglePerson[] = [];
  let pageToken: string | undefined;
  let pages = 0;
  const MAX_PAGES = 25;

  do {
    const url = new URL(`${PEOPLE_API_BASE}/people/me/connections`);
    url.searchParams.set("personFields", "names,emailAddresses,phoneNumbers,organizations,photos");
    url.searchParams.set("pageSize", "1000");
    url.searchParams.set("sortOrder", "FIRST_NAME_ASCENDING");
    if (pageToken) {
      url.searchParams.set("pageToken", pageToken);
    }

    const res = await fetch(url, {
      headers: { authorization: `Bearer ${accessToken}` },
    });

    if (!res.ok) {
      const errBody = await res.text().catch(() => "");
      throw new GoogleApiError(res.status, `Google People API error (${res.status}): ${errBody}`);
    }

    const data = (await res.json()) as {
      connections?: GooglePerson[];
      nextPageToken?: string;
    };

    if (Array.isArray(data.connections)) {
      allConnections.push(...data.connections);
    }
    pageToken = data.nextPageToken;
    pages++;
  } while (pageToken && pages < MAX_PAGES);

  const contacts = filterContactsWithoutPhotos(allConnections);
  return {
    totalContacts: allConnections.length,
    contacts,
  };
}

export async function updateContactPhoto(
  accessToken: string,
  resourceName: string,
  photoBytesBase64: string,
): Promise<{ photoUrl?: string }> {
  if (!isValidResourceName(resourceName)) {
    throw new GoogleApiError(400, "Invalid contact resourceName");
  }

  const url = `${PEOPLE_API_BASE}/${resourceName}:updateContactPhoto`;
  const res = await fetch(url, {
    method: "PATCH",
    headers: {
      authorization: `Bearer ${accessToken}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      photoBytes: photoBytesBase64,
      personFields: "photos",
    }),
  });

  if (!res.ok) {
    const errBody = await res.text().catch(() => "");
    throw new GoogleApiError(res.status, `Failed to update contact photo (${res.status}): ${errBody}`);
  }

  const data = (await res.json()) as { person?: GooglePerson };
  const photoUrl = data.person?.photos?.find((p) => !p.default)?.url;
  return { photoUrl };
}
