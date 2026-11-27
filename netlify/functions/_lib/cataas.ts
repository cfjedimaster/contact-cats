export const CATAAS_BASE = "https://cataas.com";
const CAT_ID_RE = /^[a-zA-Z0-9_-]{4,64}$/;
const ALLOWED_MIME_TYPES = new Set(["image/jpeg", "image/jpg", "image/png"]);
const MAX_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MB safety cap
const DEFAULT_MAX_SKIP = 1500;

export class CataasHttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "CataasHttpError";
    this.status = status;
  }
}

export interface RawCataasRecord {
  id?: string;
  _id?: string;
  mimetype?: string;
  tags?: string[];
}

export interface CatPoolItem {
  id: string;
  tags: string[];
}

export function isValidCatId(catId: string): boolean {
  return CAT_ID_RE.test(catId);
}

export function getCatSquareUrl(catId: string): string {
  return `${CATAAS_BASE}/cat/${encodeURIComponent(catId)}?type=square`;
}

export function isSupportedMimeType(mimeType?: string): boolean {
  if (!mimeType) return false;
  const normalized = mimeType.split(";")[0].trim().toLowerCase();
  return ALLOWED_MIME_TYPES.has(normalized);
}

export function extractCompatibleCats(records: RawCataasRecord[]): CatPoolItem[] {
  const seen = new Set<string>();
  const cats: CatPoolItem[] = [];

  for (const record of records) {
    const id = (record.id ?? record._id ?? "").trim();
    if (!id || !isValidCatId(id) || seen.has(id)) continue;
    // Google People API updateContactPhoto supports JPEG and PNG only (reject GIF/WebP)
    if (!isSupportedMimeType(record.mimetype)) continue;

    seen.add(id);
    const tags = Array.isArray(record.tags)
      ? record.tags.filter((t): t is string => typeof t === "string" && t.trim().length > 0).slice(0, 4)
      : [];
    cats.push({ id, tags });
  }

  return cats;
}

export function shuffleArray<T>(items: T[]): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

async function fetchCatListPage(limit: number, skip: number): Promise<CatPoolItem[]> {
  const listUrl = new URL(`${CATAAS_BASE}/api/cats`);
  listUrl.searchParams.set("limit", String(limit));
  listUrl.searchParams.set("skip", String(skip));

  const listRes = await fetch(listUrl, {
    headers: { accept: "application/json" },
  });

  if (!listRes.ok) {
    throw new CataasHttpError(listRes.status, `CATAAS /api/cats returned ${listRes.status}`);
  }

  const rawRecords = (await listRes.json()) as RawCataasRecord[];
  return extractCompatibleCats(Array.isArray(rawRecords) ? rawRecords : []);
}

export async function fetchCatPool(limit = 100): Promise<{
  cats: CatPoolItem[];
}> {
  const safeLimit = Math.min(Math.max(limit, 20), 150);
  const skip = Math.floor(Math.random() * DEFAULT_MAX_SKIP);

  let compatible = await fetchCatListPage(safeLimit, skip);
  if (compatible.length < Math.min(20, safeLimit) && skip > 0) {
    // Fallback to the beginning of the catalog if random skip overshot
    compatible = await fetchCatListPage(safeLimit, 0);
  }

  return {
    cats: shuffleArray(compatible),
  };
}

export async function fetchSquareCatImage(catId: string): Promise<{
  data: ArrayBuffer;
  contentType: string;
  bytes: number;
}> {
  if (!isValidCatId(catId)) {
    throw new CataasHttpError(400, "Invalid catId");
  }

  const res = await fetch(getCatSquareUrl(catId));
  if (!res.ok) {
    throw new CataasHttpError(res.status, `Failed to fetch cat image from CATAAS (${res.status})`);
  }

  const contentType = res.headers.get("content-type") ?? "";
  if (!isSupportedMimeType(contentType)) {
    throw new CataasHttpError(
      415,
      `Unsupported cat image format (${contentType || "unknown"}); Google Contacts requires JPEG or PNG`,
    );
  }

  const data = await res.arrayBuffer();
  if (data.byteLength === 0) {
    throw new CataasHttpError(502, "CATAAS returned an empty image");
  }
  if (data.byteLength > MAX_IMAGE_BYTES) {
    throw new CataasHttpError(413, "Cat image exceeds 5 MB upload limit");
  }

  return {
    data,
    contentType: contentType.split(";")[0].trim().toLowerCase(),
    bytes: data.byteLength,
  };
}

export async function fetchSquareCatBase64(catId: string): Promise<{
  base64: string;
  contentType: string;
  bytes: number;
}> {
  const { data, contentType, bytes } = await fetchSquareCatImage(catId);
  return {
    base64: Buffer.from(data).toString("base64"),
    contentType,
    bytes,
  };
}
