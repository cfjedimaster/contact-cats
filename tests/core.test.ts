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
  getCatSquareUrl,
  isValidCatId,
} from "../netlify/functions/_lib/cataas.ts";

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
});
