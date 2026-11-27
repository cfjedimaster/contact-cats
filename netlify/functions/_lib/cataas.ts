export const CATAAS_BASE = "https://cataas.com";
const CAT_ID_RE = /^[a-zA-Z0-9_-]{4,64}$/;
const ALLOWED_MIME_TYPES = new Set(["image/jpeg", "image/jpg", "image/png"]);
const MAX_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MB safety cap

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

export async function fetchCatPool(limit = 100): Promise<{
  cats: CatPoolItem[];
  totalAvailable: number;
}> {
  const safeLimit = Math.min(Math.max(limit, 20), 150);

  let totalAvailable = 1000;
  try {
    const countRes = await fetch(`${CATAAS_BASE}/api/count`, {
      headers: { accept: "application/json" },
    });
    if (countRes.ok) {
      const countJson = (await countRes.json()) as { count?: number; number?: number };
      const parsed = countJson.count ?? countJson.number;
      if (typeof parsed === "number" && parsed > safeLimit) {
        totalAvailable = parsed;
      }
    }
  } catch {
    // Fall back to default catalog estimate if /api/count is temporarily unavailable
  }

  const maxSkip = Math.max(0, totalAvailable - safeLimit);
  const skip = maxSkip > 0 ? Math.floor(Math.random() * maxSkip) : 0;

  const listUrl = new URL(`${CATAAS_BASE}/api/cats`);
  listUrl.searchParams.set("limit", String(safeLimit));
  listUrl.searchParams.set("skip", String(skip));

  const listRes = await fetch(listUrl, {
    headers: { accept: "application/json" },
  });

  if (!listRes.ok) {
    throw new Error(`CATAAS /api/cats returned ${listRes.status}`);
  }

  const rawRecords = (await listRes.json()) as RawCataasRecord[];
  const compatible = extractCompatibleCats(Array.isArray(rawRecords) ? rawRecords : []);
  return {
    cats: shuffleArray(compatible),
    totalAvailable,
  };
}

export async function fetchSquareCatBase64(catId: string): Promise<{
  base64: string;
  contentType: string;
  bytes: number;
}> {
  if (!isValidCatId(catId)) {
    throw new Error("Invalid catId");
  }

  const res = await fetch(getCatSquareUrl(catId));
  if (!res.ok) {
    throw new Error(`Failed to fetch cat image from CATAAS (${res.status})`);
  }

  const contentType = res.headers.get("content-type") ?? "";
  if (!isSupportedMimeType(contentType)) {
    throw new Error(`Unsupported cat image format (${contentType || "unknown"}); Google Contacts requires JPEG or PNG`);
  }

  const arrayBuffer = await res.arrayBuffer();
  if (arrayBuffer.byteLength === 0) {
    throw new Error("CATAAS returned an empty image");
  }
  if (arrayBuffer.byteLength > MAX_IMAGE_BYTES) {
    throw new Error("Cat image exceeds 5 MB upload limit");
  }

  return {
    base64: Buffer.from(arrayBuffer).toString("base64"),
    contentType: contentType.split(";")[0].trim().toLowerCase(),
    bytes: arrayBuffer.byteLength,
  };
}
