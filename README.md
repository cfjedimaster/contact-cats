# Contact Cats

A Netlify-hosted web app built with **Web Awesome**, **Alpine.js**, and **Netlify Functions** that signs in with Google, finds all Google Contacts missing a profile photo, and lets you assign square cat photos from [Cat as a Service (CATAAS)](https://cataas.com/).

## Features

- **Google OAuth + People API:** Server-side OAuth 2.0 flow with an AES-256-GCM encrypted HTTP-only session cookie. Automatically filters out contacts that already have a real photo (while including contacts with only Google's `default: true` monogram avatar).
- **Polite CATAAS Usage & Caching:**
  - Pulls batches of 100 JPEG/PNG cat IDs via `GET /api/cats/pool` (proxying CATAAS `/api/cats` behind Netlify durable CDN caching).
  - Proxies square cat images through `GET /api/cats/image/:id` with immutable browser caching (`max-age=86400`) and 7-day Netlify durable CDN caching (overriding CATAAS's `Cache-Control: no-store`).
  - Displays **12 contacts per page** with background prefetching for the next page so paging back and forth is instant.
  - Caches contact-to-cat assignments in `localStorage` and the contacts list in `sessionStorage` (10 min TTL; bypassed by **Refresh**).
- **Per-Card & Bulk Controls:**
  - Instant search across all photo-less contacts (name, email, phone, company).
  - **New Cat** and **Approve** per contact card.
  - **Regenerate All** (2s cooldown) and **Save All** (confirmation dialog + polite batched upload with live progress bar) for the currently visible page.
  - Saved cards stay visible with a **Saved** badge until you search, filter, or navigate pages.

## Local Development

1. Copy `.env.example` to `.env` and fill in your values:
   ```bash
   cp .env.example .env
   ```
   Generate a `SESSION_SECRET`:
   ```bash
   openssl rand -hex 32
   ```
2. Install dependencies:
   ```bash
   npm install
   ```
3. Run locally with Netlify CLI:
   ```bash
   npm run dev
   ```
   Open `http://localhost:8888`.

## Testing & Type Checking

```bash
npm run typecheck
npm test
```

## Deploying to Netlify

Set the following environment variables in **Project configuration > Environment variables** (scoped to **Functions**):

- `GOOGLE_CLIENT_ID`
- `GOOGLE_CLIENT_SECRET` (mark as Secret)
- `SESSION_SECRET` (mark as Secret)

Add your production callback URL `https://<your-site>.netlify.app/api/auth/callback` to your Google Cloud OAuth client's **Authorized redirect URIs**.
