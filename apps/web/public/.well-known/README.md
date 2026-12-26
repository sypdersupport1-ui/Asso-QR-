# Universal App-Link Route Preparation

The permanent ASSO Universal Ordering route is:

- `/order` (`apps/web/src/app/order/page.tsx`)

This route intentionally contains no tenant, outlet, screen, seat, or encrypted QR token in its URL path so a single printed QR code works across all participating cinema locations and seats, and can later be bound to:

- **Android App Links:** `/.well-known/assetlinks.json` (requires approved production domain, Android package name, and SHA-256 signing certificate fingerprint).
- **Apple Universal Links:** `/.well-known/apple-app-site-association` (requires approved production domain, Apple Team ID, and iOS bundle identifier, matching `paths: ["/order", "/order/*"]`).

Placeholder configuration files are intentionally omitted until the production domain and native app identifiers are finalized.
