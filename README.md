# Beyond the Bus Stop (BTBS): API

Crowd-verified danfo/keke routes, fare ranges and a live confidence score for Lagos commuters, plus a safety layer, live trip sharing and Boosted Placement advertising for local businesses.

TypeScript · Express 5 · MongoDB (Mongoose 9) · Socket.IO · Redis (optional)

---

## Getting started

```bash
npm install
cp .env.example .env      # set MONGO_URI and JWT_SECRET at minimum
npm run dev               # http://localhost:5000 (REST + Socket.IO on the same port)
```

On macOS, port 5000 is taken by AirPlay Receiver: set `PORT=5055` in `.env` and point the frontend's `VITE_API_BASE_URL` at `http://localhost:5055/api`. Without an email key, development prints emails (OTP codes included) to the server log.

| Script | What it does |
|---|---|
| `npm run dev` | Run from source with reload (`tsx watch`) |
| `npm run build` | Compile `src/` → `dist/` |
| `npm start` | Run the compiled server |
| `npm run typecheck` | Type-check without emitting |
| `npm run db:migrate` | Build indexes, backfill geo fields, lowercase emails (safe to re-run; add `-- --dry-run` to preview) |
| `npm run make-admin -- you@example.com` | Give an existing account the admin role |
| `npm run seed:dev` | Fill a **local** database with demo data for the admin portal (refuses non-localhost `MONGO_URI`) |

## Deploying

### Render (recommended)

`render.yaml` is a Render Blueprint: in Render choose **New → Blueprint**, pick this repo, and fill in the values it asks for (see `.env.example`). It builds with `npm ci --include=dev && npm run build`, starts with `npm start` and health-checks `GET /health`.

- **Database:** MongoDB Atlas. In Atlas → Network Access allow `0.0.0.0/0` (Render's outbound IPs are not fixed on the free plan).
- **Email:** Resend over HTTPS. Render's free plan blocks SMTP ports, so Gmail SMTP only works on a paid instance.
- **Free plan sleeps** after 15 minutes idle; the next request takes about a minute. Open the app shortly before a demo, or use the Starter plan.
- **After the first deploy**, run the migration once from your machine against the production database (the free plan has no shell):
  `MONGO_URI="<atlas uri>" JWT_SECRET=x npm run db:migrate`

### Other hosts (Pxxl, etc.)

- **Build command:** `npm ci --include=dev && npm run build` · **Start command:** `npm start` · **Health check:** `GET /health`
- Set `NODE_ENV=production` and the variables in `.env.example`.
- On Pxxl, turn on **WebSocket Support** for the domain (Domains → Settings), or live trip sharing will fail silently.

### Running more than one instance

The app is stateless apart from Socket.IO rooms. To scale horizontally:

1. Set `REDIS_URL`. Cache entries, rate-limit counters and Socket.IO trip rooms are then shared across instances.
2. Enable sticky sessions on the load balancer (needed only for Socket.IO's polling fallback).
3. Background jobs use a MongoDB lock, so leaving `RUN_JOBS=true` on every instance is safe.

---

## Maps provider

All maps features go through `src/services/maps`, which has two interchangeable providers:

| | `MAPS_PROVIDER=osm` (default) | `MAPS_PROVIDER=google` |
|---|---|---|
| Search / autocomplete | Photon | Places API (New) |
| Place details | cached search result, then Nominatim | Places API (New) |
| Nearby hospitals / police / markets | Overpass, with automatic Photon fallback | Places API (New) |
| Directions + travel time | OSRM | Routes API |
| Reverse geocoding | Photon | Geocoding API v4 |

Responses have the same shape either way, so switching providers needs no frontend change. Every maps call is cached (memory, plus Redis when configured). The public OSM servers are free but fair-use only, so before heavy traffic point the `OSM_*_URL` variables at a hosted or self-hosted instance, or switch to Google.

---

## API reference

Base URL: `/api`. Errors are always `{ "success": false, "message": "..." }`.

### Auth: `/api/auth`
| Method | Path | Notes |
|---|---|---|
| POST | `/register-commuter` | `{ fullName, email, password }`; emails a 6-digit OTP |
| POST | `/register-business` | `{ businessName, email, password, category }`; starts the 7-day free trial |
| POST | `/verify-otp` | `{ email, otp }`; 5 wrong attempts locks the code |
| POST | `/resend-otp` | `{ email }` |
| POST | `/login` | `{ email, password, expectedRole: "commuter" \| "business" }` → token |
| POST | `/forgot-password` · `/verify-reset-otp` · `/reset-password` | Password reset by OTP |
| GET / PATCH | `/profile` | 🔒 |
| POST | `/profile/avatar` | 🔒 multipart `profilePicture` |

### Routes and fares
| Method | Path | Auth |
|---|---|---|
| GET | `/routes/search?originLat&originLng&destinationLat&destinationLng[&radius][&vehicleType][&originName&destinationName]` | public (records a recent search when signed in) |
| GET | `/routes?page&limit` | public |
| GET | `/routes/:id` | public |
| POST | `/routes/create` | 🔒 |
| PUT | `/routes/:id` | 🔒 business (own routes) / admin |
| DELETE | `/routes/:id` | 🔒 admin |
| GET | `/confirmations/routes/:routeId?page&limit` | public |
| POST | `/confirmations/:routeId` | 🔒 `{ confirmedFare, fareFairness 1-5, everOvercharged, easeFindingTransport 1-5, notes? }`; 30-min cooldown per route |
| PATCH / DELETE | `/confirmations/:confirmationId` | 🔒 owner / admin |
| POST | `/reports` | 🔒 `{ routeId, reportType, description? }`; 30-min cooldown |

### Commuter account: `/api/users/me` 🔒
| Method | Path | Purpose |
|---|---|---|
| GET | `/saved-routes` | Saved routes, newest first |
| POST / DELETE | `/saved-routes/:routeId` | Save / unsave |
| GET / DELETE | `/recent-searches` | Last 10 searches |
| GET / PUT | `/trusted-contacts` | `{ contacts: [{ name, email }] }`, up to 3 |

### Trips (sharing)
| Method | Path | Auth |
|---|---|---|
| POST | `/trips` | 🔒 `{ routeId }` |
| GET | `/trips/:tripId` | 🔒 owner |
| PATCH | `/trips/:tripId/start` · `/end` | 🔒 owner; ending clears the location and deletes the trip after 30 days |
| GET | `/trips/:tripId/share` | 🔒 share URL, WhatsApp text, estimated travel time and arrival |
| POST | `/trips/:tripId/notify` | 🔒 emails the trip to `{ contact: { name, email } }` or the saved trusted contacts |
| PATCH | `/trips/:tripId/location` | 🔒 REST fallback for live location |
| GET | `/trips/public/:shareToken` | public (location only while the trip is active) |
| GET | `/trips/public/:shareToken/directions` | public |

### Maps and safety
| Method | Path |
|---|---|
| GET | `/places/autocomplete?input=` |
| GET | `/places/details/:placeId` |
| GET | `/places/reverse-geocode?lat&lng` |
| GET | `/locations/search?q=` |
| GET | `/locations/nearby?lat&lng&type=hospital\|police\|market[&radius]` |
| GET | `/safety-points` · `/safety-points/category/:category` |
| POST | `/safety-points` (🔒 admin) |

### Advertisers (Boosted Placement)
| Method | Path | Auth |
|---|---|---|
| GET | `/listings?lat&lng&radius&limit` | public; sponsored listings come first and are labelled `sponsored: true` |
| GET | `/listings/:listingId` | public; records a view (once per viewer per 30 min) |
| GET | `/listings/my` | 🔒 business |
| POST / PUT | `/listings` · `/listings/:listingId` | 🔒 business with an active trial or subscription |
| DELETE | `/listings/:listingId` | 🔒 business |
| POST | `/listings/upload` | 🔒 business, multipart `photos` (max 5) |
| GET / POST | `/reviews/:listingId` | public / 🔒 (one review per user) |
| GET | `/analytics/business?period=7\|30` · `/analytics/listings` | 🔒 business |
| POST | `/payments/initialize` | 🔒 business `{ plan: "weekly" \| "monthly" }` (₦1,500 / ₦5,500) |
| GET | `/payments/verify/:reference` | 🔒 business |
| GET | `/subscription/status` | 🔒 business |
| POST | `/webhooks/paystack` | Paystack signature required |

### Team admin: `/api/admin` 🔒 admin
Used by the admin portal (`beyondthebusstop-admin`). Every write records an `AuditLog` entry; writes are limited to 60 a minute per admin.

| Method | Path | Purpose |
|---|---|---|
| GET | `/stats` | Headline totals |
| GET | `/metrics?from=YYYY-MM-DD&to=YYYY-MM-DD&refresh=true` | Range totals, previous-range totals, daily series (Lagos days); cached 5 min |
| GET | `/users?q&role&verified&status&page&limit` · `/users/:userId` | Search and detail (no trusted contacts, locations or secrets) |
| PATCH | `/users/:userId` | `{ action: "verify" \| "suspend" \| "unsuspend", reason? }` (reason required to suspend) |
| GET | `/routes?q&vehicleType&confidenceLevel&visibility&stale&page` · `/routes/:routeId` | Route list and detail with reports and confirmations |
| PATCH | `/routes/:routeId` | Route fields and/or `hidden: boolean`, `reason?` |
| DELETE | `/routes/:routeId` | `{ reason }` required |
| GET | `/reports?status` | Queue (pending = oldest first) |
| PATCH | `/reports/:reportId` | `{ status, note? }`; resolved/rejected notify the reporter |
| GET | `/businesses?status&q&page` | Advertiser list |
| PATCH | `/businesses/:businessId/subscription` | `{ status, days? \| endDate?, reason? }` |
| GET | `/payments?status&plan&q&page` | Payments plus 7/30/90-day revenue |
| GET | `/announcements/audience?audience` | Accounts and push devices an audience reaches |
| GET / POST | `/announcements` | History with results / `{ title ≤120, body ≤400, url?, audience: all\|commuter\|business }` (3 a day per admin) |
| GET | `/announcements/:announcementId` | One announcement with live counts |
| GET | `/audit-log?adminId&action&targetType&targetId&page` | Read-only audit trail |

Announcements are queued and sent by the `send-announcements` background job in batches of 200 through `notify()` (inbox + push, never email), under the job lock.

Suspended accounts (`User.status: "suspended"`) can't log in and get 403 from every authenticated route. Hidden routes (`Route.hidden`) are left out of every public query. Admin tokens last 8 hours.

Sign-up rejects disposable/temporary email domains and plus-tagged Gmail addresses (`src/lib/disposableEmail.ts`).

---|---|---|
| GET | `/stats` | Commuters, routes, high-confidence routes, weekly confirmations, active advertisers, 90-day revenue |
| GET | `/businesses?status&page&limit` | Advertiser list |
| PATCH | `/businesses/:businessId/subscription` | `{ status, days? \| endDate? }`; set trial/paid/expired without a redeploy |
| GET | `/reports?status=pending` | Report review queue |
| GET / PATCH | `/reports/route/:routeId` · `/reports/:reportId` | Review reports |

---

## Live trip sharing (Socket.IO)

Each shared trip is a room `trip:<shareToken>`. Senders connect with `auth: { token }`; viewers connect anonymously.

| Client → server | Payload | |
|---|---|---|
| `joinTrip` | `shareToken` | Viewer joins; immediately receives the last known position if the trip is live |
| `locationUpdate` | `{ shareToken, latitude, longitude }` | Owner only; broadcast instantly, saved at most every 5 s |
| `stopLocationSharing` | `shareToken` | Owner only |

| Server → client | Payload |
|---|---|
| `locationUpdated` | `{ tripId, latitude, longitude, updatedAt }` |
| `locationSharingStopped` | — |
| `tripError` | `{ message }` |

---

## Confidence score

Computed from confirmations in the last 7 days, recalculated on every confirmation and refreshed hourly (freshness decays):

| Component | Weight | Basis |
|---|---|---|
| Fare Agreement | 30% | Share of reports within ±10% of the median fare |
| Report Strength | 20% | Report count ÷ 20, capped at 100% |
| Data Freshness | 15% | 100 − (hours since newest report ÷ 168 × 100) |
| Fare Fairness | 15% | (average 1–5 rating − 1) ÷ 4 |
| Overcharge Evidence | 10% | 100% − share of "I was overcharged" |
| Ease of Finding Transport | 10% | (average 1–5 rating − 1) ÷ 4 |

≥ 70 → **High**, ≥ 40 → **Medium**, otherwise **Unconfirmed**. The displayed fare range is the 10th–90th percentile of the latest 200 confirmations (min–max when there are fewer than 5), so one bad or malicious entry can't distort it.

---

## Project structure

```
src/
├── server.ts            # boot, graceful shutdown
├── app.ts               # Express app, middleware, health check
├── config/              # env (validated), db, redis, cloudinary
├── lib/                 # cache, errors, geo, logger, otp, email, paystack, time
├── middleware/          # auth (+ user cache), rate limits, validation, uploads, errors
├── models/              # Mongoose schemas + indexes
├── validators/          # express-validator chains
├── controllers/         # request handlers
├── services/            # confidence score, subscriptions, maps (osm | google)
├── sockets/             # live trip sharing
├── jobs/                # subscription expiry, confidence refresh, stale-trip cleanup
├── emails/              # HTML email templates
├── routes/              # all API routes in one place
└── scripts/             # migrate, make-admin
```
