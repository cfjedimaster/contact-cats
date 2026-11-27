import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  encryptSession,
  decryptSession,
  type SessionPayload,
} from "../netlify/functions/_lib/session.ts";
import {
  filterContactsWithoutPhotos,
  hasRealPhoto,
  isValidResourceName,
  type GooglePerson,
} from "../netlify/functions/_lib/google.ts";
import {
  extractCompatibleCats,
  fetchCatPool,
  getCatSquareUrl,
  isValidCatId,
} from "../netlify/functions/_lib/cataas.ts";
import catImageHandler from "../netlify/functions/cat-image.mts";
import type { Context } from "@netlify/functions";

describe("session encryption", () => {
  const secret = "test-super-secret-key-for-aes-256-gcm-encryption";
  const samplePayload: SessionPayload = {
    accessToken: "ya29.sample-access-token",
    expiresAt: Date.now() + 3600_000,
    user: {
      name: "Ada Lovelace",
      email: "ada@example.com",
      picture: "https://example.com/ada.jpg",
    },
  };

  it("round-trips a valid session payload", () => {
    const token = encryptSession(samplePayload, secret);
    const decoded = decryptSession(token, secret);
    assert.deepEqual(decoded, samplePayload);
  });

  it("rejects tampered tokens", () => {
    const token = encryptSession(samplePayload, secret);
    const tampered = `${token.slice(0, -2)}AA`;
    assert.equal(decryptSession(tampered, secret), null);
  });

  it("rejects tokens decrypted with the wrong secret", () => {
    const token = encryptSession(samplePayload, secret);
    assert.equal(decryptSession(token, "wrong-secret"), null);
  });

  it("rejects expired sessions", () => {
    const expired: SessionPayload = {
      ...samplePayload,
      expiresAt: Date.now() - 1000,
    };
    const token = encryptSession(expired, secret);
    assert.equal(decryptSession(token, secret), null);
  });
});

describe("Google Contacts filtering", () => {
  it("treats missing photos and default-only photos as photo-less", () => {
    assert.equal(hasRealPhoto({ resourceName: "people/c1" }), false);
    assert.equal(hasRealPhoto({ resourceName: "people/c2", photos: [] }), false);
    assert.equal(
      hasRealPhoto({
        resourceName: "people/c3",
        photos: [{ url: "https://lh3.googleusercontent.com/default", default: true }],
      }),
      false,
    );
    assert.equal(
      hasRealPhoto({
        resourceName: "people/c4",
        photos: [
          { url: "https://lh3.googleusercontent.com/default", default: true },
          { url: "https://lh3.googleusercontent.com/real" },
        ],
      }),
      true,
    );
  });

  it("filters, normalizes fallbacks, skips blank contacts, and sorts alphabetically", () => {
    const connections: GooglePerson[] = [
      {
        resourceName: "people/c100",
        names: [{ displayName: "Zoe Smith" }],
        emailAddresses: [{ value: "zoe@example.com" }],
        photos: [{ default: true }],
      },
      {
        resourceName: "people/c101",
        names: [{ displayName: "Has Real Photo" }],
        photos: [{ url: "https://example.com/photo.jpg", default: false }],
      },
      {
        resourceName: "people/c102",
        emailAddresses: [{ value: "alex@example.com" }],
        organizations: [{ name: "Acme Corp" }],
      },
      {
        // Ghost contact with no name/email/phone/org
        resourceName: "people/c103",
        photos: [{ default: true }],
      },
    ];

    const filtered = filterContactsWithoutPhotos(connections);
    assert.equal(filtered.length, 2);
    assert.equal(filtered[0].resourceName, "people/c102");
    assert.equal(filtered[0].displayName, "alex@example.com");
    assert.equal(filtered[0].subtitle, "Acme Corp");
    assert.equal(filtered[1].resourceName, "people/c100");
    assert.equal(filtered[1].displayName, "Zoe Smith");
    assert.equal(filtered[1].subtitle, "zoe@example.com");
  });

  it("validates Google Contact resource names strictly", () => {
    assert.equal(isValidResourceName("people/c123456789"), true);
    assert.equal(isValidResourceName("people/c_abc-123"), true);
    assert.equal(isValidResourceName("people/../evil"), false);
    assert.equal(isValidResourceName("https://evil.example/people/c1"), false);
  });
});

describe("CATAAS pool & ID helpers", () => {
  it("filters to JPEG and PNG only and deduplicates IDs", () => {
    const cats = extractCompatibleCats([
      { id: "catJpeg1", mimetype: "image/jpeg", tags: ["cute"] },
      { _id: "catPng22", mimetype: "image/png", tags: ["tabby"] },
      { id: "catGif33", mimetype: "image/gif", tags: ["animated"] },
      { id: "catWebp4", mimetype: "image/webp", tags: ["modern"] },
      { id: "catJpeg1", mimetype: "image/jpeg", tags: ["duplicate"] },
      { id: "../bad", mimetype: "image/jpeg", tags: [] },
    ]);

    assert.equal(cats.length, 2);
    assert.deepEqual(
      cats.map((c) => c.id),
      ["catJpeg1", "catPng22"],
    );
  });

  it("validates cat IDs and builds square CATAAS URLs", () => {
    assert.equal(isValidCatId("ef1jXBKVt8EjMWus"), true);
    assert.equal(isValidCatId("../../etc/passwd"), false);
    assert.equal(
      getCatSquareUrl("ef1jXBKVt8EjMWus"),
      "https://cataas.com/cat/ef1jXBKVt8EjMWus?type=square",
    );
  });

  it("fetchCatPool skips /api/count and falls back to skip=0 when a random skip is too sparse", async () => {
    const originalFetch = globalThis.fetch;
    const requestedUrls: string[] = [];

    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      requestedUrls.push(url);

      if (requestedUrls.length === 1) {
        return new Response(JSON.stringify([{ id: "onlyOneCat", mimetype: "image/jpeg" }]), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }

      const fallbackCats = Array.from({ length: 25 }, (_, i) => ({
        id: `fallbackCat${i}`,
        mimetype: "image/jpeg",
      }));
      return new Response(JSON.stringify(fallbackCats), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;

    try {
      const result = await fetchCatPool(50);
      assert.equal(requestedUrls.some((u) => u.includes("/api/count")), false);
      assert.equal(result.cats.length, 25);
      if (requestedUrls.length === 2) {
        assert.match(requestedUrls[1], /skip=0/);
      }
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe("cat-image proxy function", () => {
  const makeContext = (id: string) => ({ params: { id } }) as unknown as Context;

  it("rejects invalid cat IDs with 400 and no-store", async () => {
    const res = await catImageHandler(new Request("https://example.test/api/cats/image/bad"), makeContext("../bad"));
    assert.equal(res.status, 400);
    assert.equal(res.headers.get("cache-control"), "no-store");
  });

  it("proxies valid cat images with immutable browser and Netlify durable cache headers", async () => {
    const originalFetch = globalThis.fetch;
    const fakeJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);

    globalThis.fetch = (async () =>
      new Response(fakeJpeg, {
        status: 200,
        headers: {
          "content-type": "image/jpeg",
          "cache-control": "no-store",
        },
      })) as typeof fetch;

    try {
      const res = await catImageHandler(
        new Request("https://example.test/api/cats/image/validCat123"),
        makeContext("validCat123"),
      );
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("content-type"), "image/jpeg");
      assert.equal(res.headers.get("cache-control"), "public, max-age=86400, immutable");
      assert.match(res.headers.get("netlify-cdn-cache-control") ?? "", /durable/);
      assert.equal((await res.arrayBuffer()).byteLength, fakeJpeg.byteLength);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("does not cache upstream 404 responses", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response("Not found", { status: 404 })) as typeof fetch;

    try {
      const res = await catImageHandler(
        new Request("https://example.test/api/cats/image/missingCat123"),
        makeContext("missingCat123"),
      );
      assert.equal(res.status, 404);
      assert.equal(res.headers.get("cache-control"), "no-store");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
