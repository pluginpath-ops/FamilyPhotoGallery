# Plan: email and push alerts (issue #6)

Status: **draft for the owner's review. Nothing here is built.** Written 2026-12-09 against `main` at `2f8b2b9`.
Scope: planning only. No code, branches, PRs, deploys or sign-ups were made. Real family and site names are deliberately absent; examples use made-up names and `example.com`.

## 0. Summary of the design

- **Device sync: a person's devices are grouped, never accounts.** A device row already exists for every signed-in browser (`devices`, cookie `{ d }`). A device may join a **sync group** with the person's other browsers (phone, laptop, the Home Screen app). A sync group shares the **alert settings** (switches, follows, one email, one debounce) and **one identity on the leaderboard** (counts add up even if each device typed a different name). It shares nothing else: no permissions, upload rights or sign-in; each device keeps its own level and its own edit-log name. Devices join only by **proving they are the same person's**: a pairing code shown on a device already in the group, or confirming the same email; or the **admin groups them** and the people are told. There is no email login, no password reset and no profile.
- **Email is optional and held apart.** Stored in its own table, encrypted at rest with a site secret, found again only through a keyed hash. No existing route, export, edit-log row or script reads it.
- **Nothing is sent until the address is confirmed** (a 6-character code, valid 5 minutes, typed back into the site). Every message has unsubscribe links and `List-Unsubscribe` headers.
- **The server keeps facts, not per-recipient rows.** A small append-only `alert_events` table records "something happened" (a tag, a request, an access request). Each device holds a *cursor* (the last event and photo it has been told about). A short cron "sweep" works out, per eligible device, what is new since its cursor and sends **at most one** message. That one design gives us the debounce, the "collect what was missed", the one-alert-per-bulk-upload rule and flood safety, with no queue and no Durable Objects.
- **Follows are rules.** A follow is a person, a saved group, or a rule (`descendants_of`, `tree_of`, as in #20), resolved at send time with `peopleInRule` / `peopleInGroup` from `src/family.js`, so people added to the tree later are included.
- **Push is a second channel for the same switches and the same message.** Own small VAPID/aes128gcm module on Web Crypto, a `push_subscriptions` table, `push` and `notificationclick` handlers in `public/sw.js`.
- **Mail goes through one small `src/mail.js` with two adapters** (Cloudflare Email Service, Resend), chosen by a Worker var. Recommendation below (section 1).

### In plain words, with examples

- **Ann** turns on "New photos" and enters her email. A 6-character code arrives (`K7Q-2M9`). She types it in. Done.
- Bob uploads 40 photos at 10:00. The site waits until they are 30 minutes old, then sends Ann **one** email: "40 new photos". It does not send 40 emails.
- If Ann opens the site at 10:20, she has seen them. No email.
- After one email, Ann gets no more until she visits again, or 7 days pass.
- Ann's phone and laptop are one person: she joins them with a code (**Device sync**). They share her settings and her leaderboard row.
- Emails say *why* they were sent ("You were newly tagged in a photo") and never show names or photos.
- Everything is off until Ann turns it on.

## 1. Sending email from a Worker

Checked 2026-12-09. Cloudflare's pages below were read in full; the rest of this section comes from search results and from my own background knowledge and is marked.

### 1.1 Cloudflare Email Service ("Email Sending") — read from Cloudflare's docs

Source pages (all under `developers.cloudflare.com/email-service/`): overview, `platform/pricing`, `platform/limits`, `configuration/send-bindings`, `configuration/domains`, `api/send-emails/workers-api`, `reference/headers`. Their embedded modified dates run from 2026-11-11 to 2026-12-07, so this is very new.

- **Binding:** `[[send_email]] name = "EMAIL"` in the Wrangler config; `env.EMAIL.send({ from, to, subject, text, html, headers })`. No API key to store.
- **Recipients:**
  - **Workers Paid + an onboarded sending domain: any recipient.**
  - **Workers Free: only "verified destination addresses" in the account** (error `E_RECIPIENT_PLAN_RESTRICTED` otherwise). Useless for family members, fine for the admin's own test address.
  - Binding options (`destination_address`, `allowed_destination_addresses`, `allowed_sender_addresses`) only narrow; they do not lift the plan limit.
- **Cost:** Workers Paid ($5/month per account minimum) includes 3,000 sends a month, then $0.35 per 1,000. Sends to verified destinations are free and uncounted. README's cost table currently says "Workers Paid is $5/month if you ever need more": the owner must say whether the account is on Paid (confirmed by the owner: Workers Paid; see D1).
- **Limits:** 50 recipients per message, 25 MiB. **No numeric daily or per-second limit is published** ("new accounts start conservative and scale"); errors `E_DAILY_LIMIT_EXCEEDED`, `E_RATE_LIMIT_EXCEEDED`; there is a limit-increase form. Our volume (tens of messages a day at most) should be far inside any default, but this is not verifiable from the docs.
- **Status:** the overview labels it **Beta**; other pages don't. Treat it as beta.
- **DNS:** "Onboard domain" creates locked records automatically: SPF and DKIM on a `cf-bounce.<domain>` subdomain, an MX for bounces there, and a DMARC record `p=reject` **only if none exists**. Described for domains on Cloudflare DNS (our sites already require a zone in the same Cloudflare account for `routes … custom_domain`). Propagation 5–15 minutes. I did not find whether a domain on other DNS can be used.
- **Headers:** `List-Unsubscribe` (https URL and/or mailto) and `List-Unsubscribe-Post: List-Unsubscribe=One-Click` are allowlisted and DKIM-signed; `List-Id`, `Precedence`, `Auto-Submitted`, any `X-*` too. `From/To/Subject/Date/Message-ID` are not settable in `headers`.
- **Bounces and complaints:** an account suppression list exists (a suppressed recipient makes the send fail with `E_RECIPIENT_SUPPRESSED`, so we can detect it). **I found no documented bounce/complaint webhook**; the overview mentions sending events to a Queue, which I did not read. So feedback to us is thin: we would learn of hard failures from send errors and the dashboard's activity log, not from per-recipient events.
- **Not verified:** deliverability to Gmail, Outlook and iCloud for a brand-new sending domain (nobody can know this without sending); whether beta terms change pricing later.

### 1.2 Cloudflare Email Routing (`send_email` as it used to be)

The older binding only sent to **verified destination addresses** (and reply-to-inbound). It cannot mail arbitrary family members. Ruled out. Email Routing is also not needed for us (we receive no mail).

### 1.3 Outside senders (from search results and background knowledge: confirm on the vendor's own page before signing up)

| Sender | Fit | Notes |
|---|---|---|
| **Resend** | Best fallback. HTTPS API via `fetch`, no dependency. | Search results (third-party guides plus Resend's own pricing page): free tier 100 emails/day, 3,000/month; sources disagreed on whether free includes 1 or 3 domains. Needs SPF + DKIM (+ DMARC advised) records at the DNS host (copy-paste TXT/CNAME). Bounce and complaint webhooks exist (from background knowledge). Supports custom headers. |
| **Postmark** | Excellent deliverability, strict "transactional only" rules, no meaningful free tier (background knowledge, unverified). | Fine but a paid vendor for a tiny family site; not first choice. |
| **MailChannels** | Used to be free from Workers; that free integration ended in 2024 (background knowledge, unverified), now a paid API. | Skip. |
| Amazon SES, SendGrid, Mailgun | Work, but heavier accounts, sandbox approval (SES), or free tiers removed (SendGrid, per a 2026 search result). | Skip. |

Any outside sender means: a third party sees every recipient address and subject (disclose it in the help page), one more secret (`RESEND_API_KEY`), and DNS records added by hand.

### 1.4 Recommendation

1. **Settled default: Cloudflare Email Service.** The owner confirmed the account is on Workers Paid (Billing → Subscriptions shows it; renews 2027-01-02), so any recipient works. Reasons: no new vendor, no API key, nobody outside Cloudflare sees recipient addresses, DNS is automatic for a domain we already host there, headers we need are supported, and it matches the repo's all-Cloudflare design.
2. **Fallback only: Resend**, selected by a var. Used **only if** the dog-site deliverability tests (5 below) show Cloudflare mail landing in spam or being refused, or if we later need bounce webhooks to prune dead addresses automatically. Not built or configured unless needed (the adapter exists so the switch is a config change).
3. **Build `src/mail.js` as a two-adapter module from the first email PR**, so the choice is a config switch, not a rewrite: `MAIL_PROVIDER = "cloudflare" | "resend"` (var), `MAIL_FROM` (var, e.g. `alerts@mail.example.com`), `RESEND_API_KEY` (secret, only for Resend).
4. **One sending subdomain per site, named `mail.<site host>`.** Example: a site at `photos.example.com` sends from `alerts@mail.photos.example.com`; a second site at `kin.example.com` sends from `mail.kin.example.com`. Why per site: each site builds its own sender reputation, a problem on one can't hurt another, and the name tells a reader which site the mail is from. Why not `<site>mail.example.com`: it works too, but it sits beside the site's name instead of under it and is easier to mistake for a different domain. **Not verified:** that Cloudflare's onboarding accepts a subdomain two levels below the zone; test it on the dog site first (fallback: `<site>mail.<your domain>` one level below the zone).
5. **Test before trusting:** on the dog site, send the code email to a Gmail and an Outlook address the owner controls (and any others they have); check it lands in the inbox, not spam, and open "Show original" (Gmail) or the message source (Outlook) to see SPF, DKIM and DMARC all **pass**, and that Gmail shows its own *Unsubscribe* button (the `List-Unsubscribe` header working). Also test the Email Routing side only if you use it. Resend only if this fails.

What I could not verify: Cloudflare's real-world deliverability and daily limit for new accounts; non-Cloudflare-DNS support; bounce event delivery; Resend's current free-tier domain count; any provider's terms regarding "family alerts" as transactional. All need a hands-on check on the dog site.

### 1.5 What the owner does by hand (email)

- **Plan:** confirmed by the owner as Workers Paid (no check needed). The admin panel keeps a plain-words message if Cloudflare ever answers "plan restricted" (for example after a downgrade), as a safety net only.
- Cloudflare path: Dashboard → Email Service → Email Sending → onboard the sending subdomain (records are created automatically; wait for "verified"); add `[[send_email]] name = "EMAIL"` and the vars to that site's Wrangler config (the plan adds the example lines to `wrangler.example.jsonc`).
- Resend path: create an account and API key, add the domain, paste the DNS records Resend shows, `npx wrangler secret put RESEND_API_KEY`.
- Either path: choose the from address (`alerts@mail.<site host>`) and a DMARC policy for the sending subdomain (start with `p=none` plus a report address the owner reads, move to `quarantine` after a few clean weeks).

## 2. Web Push on Workers

- **Protocol pieces:** VAPID (RFC 8292: an ES256 JWT in the `Authorization` header, plus the public key) and payload encryption `aes128gcm` (RFC 8291 on RFC 8188). All doable with Web Crypto (`ECDH` P-256, `HKDF`, `AES-GCM`, `ECDSA`), no Node APIs. The Node `web-push` package does **not** run on Workers (search result: it relies on `createECDH`).
- **Decision: write our own ~120-line `src/webpush.js`** and test it against the RFC 8291 Appendix A test vector, instead of adding a dependency. Reasons: the repo's checklist says no new dependency without reading it; the package.json holds only Wrangler; and the code is small and well specified. If the owner prefers a library, three Workers-compatible ones turned up (web-push-neo, @block65/webcrypto-web-push, PushForge): I did not verify their maintenance, so check before choosing.
- **Keys:** one VAPID P-256 key pair per site, generated once by `npm run vapid` (new script, prints a JWK and the public key; nothing written into the repo). Private key = secret `VAPID_PRIVATE_KEY`; public key and `VAPID_SUBJECT` (a `mailto:` address, which the admin chooses, may be a generic mailbox) are vars. Changing the key invalidates all subscriptions (they are bound to the public key), so treat it as permanent.
- **Subscription storage:** table `push_subscriptions` (section 3). The endpoint URL is a capability: whoever has it can send the device a push. Never returned by any API, never logged.
- **Sending:** `POST endpoint` with `TTL: 86400`, `Urgency: low`, `Topic: alerts` (a newer push replaces one still waiting), body = encrypted JSON `{ title, body, url, tag }`. Payload is generic: counts, no names, no thumbnails (lock screens are seen by bystanders; the content is end-to-end encrypted to the browser, but the notification text is not private once shown).
- **Dead subscriptions:** HTTP 404 or 410 → delete the row now. 429/5xx → keep, `fail_count += 1`, honour `Retry-After`, and delete after 7 days of consecutive failures. Rows unused for 270 days are removed by the daily cron.
- **Service worker (`public/sw.js`):** today it only handles the Share-Sheet POST and does `skipWaiting` + `clients.claim`. Add:
  - `push`: parse the payload (fall back to a generic "New activity" if it can't), `showNotification` **always** (iOS revokes permission if a push shows nothing).
  - `notificationclick`: close, then focus an open client and navigate it, else `clients.openWindow`. The target `url` is taken only from the payload, accepted only if it starts with `/#/` (same-origin path), otherwise `/`.
  - `pushsubscriptionchange`: re-subscribe with the saved public key and `POST` the new subscription (if it can't, do nothing; the device will see "Phone notifications: needs turning on again" next time).
  - Existing `fetch` handler stays untouched; share-target tests must still pass.
- **Permission UX:** `Notification.requestPermission()` only from the tap on "Turn on phone notifications", after one plain sentence of what will arrive. If the permission is `denied`, show "Notifications are blocked for this site in your phone's settings" and nothing else (the page can't re-ask). No prompt on first run, no prompt on page load, ever.
- **iOS / iPadOS:** Web Push works only for a site **added to the Home Screen**, iOS/iPadOS 16.4 or later; not in a Safari tab. Detect it (not `navigator.standalone` and no `PushManager` → show "Add this site to your Home Screen first" with a link to the existing help screenshots in `public/help/`). I believe a Home Screen app has **its own cookie storage, separate from Safari** (widely reported; **unverified here, test on a real iPhone**). If true, the installed app is a *new device* that must sign in again, which is a strong reason for the "switching devices" flow in section 3.4 to be good and short.
- **Android:** Chrome and other Chromium browsers and Firefox work in a normal tab or the installed app.
- **Not guaranteed:** battery savers delay or drop; email stays the fallback.
- **What I could not verify:** current iOS behaviour for "declarative" push on the newest iOS releases; delivery latency; exact FCM/APNs rate behaviour. All need a device test.

## 3. Data model and migrations

Next free migration number is **0023** (last is `0022_access_requests.sql`; `scripts/check-migrations.mjs` insists on no gaps, so each PR takes the next number in order of merge; I list them as 0023 to 0026 below and the PR that merges first takes the lowest). All additive (only `CREATE TABLE` and `CREATE INDEX`), no change to `devices`, in line with the pre-deploy checklist. **Rolling back the code is safe**: old code ignores the new tables.

### 0023_device_sync.sql (ships first, useful without any alerts)

```sql
-- A sync group: one person's devices that share alert settings. Created when a device first opens the Alerts screen.
CREATE TABLE device_syncs (
  id         TEXT PRIMARY KEY,               -- random
  name       TEXT,                           -- optional "show me on the leaderboard as…"; default: the most recently active member's name
  forced     INTEGER NOT NULL DEFAULT 0,     -- 1 if the admin put devices together (shown to the members)
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE device_sync_members (
  device_id  TEXT PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE,   -- a device is in at most one sync group
  sync_id  TEXT NOT NULL REFERENCES device_syncs(id) ON DELETE CASCADE,
  joined_at  TEXT NOT NULL DEFAULT (datetime('now')),
  via        TEXT NOT NULL                   -- first | code | email | admin
);
CREATE INDEX device_sync_members_sync ON device_sync_members(sync_id);
-- A pairing code shown on a device that is already in the sync group: 6 characters, 5 minutes, single use. Only its hash is stored.
CREATE TABLE device_sync_codes (
  code_hash  TEXT PRIMARY KEY,
  sync_id  TEXT NOT NULL REFERENCES device_syncs(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL
);
```

Used by: the leaderboard and "added since my last edit" (3.5), the Alerts screen, the admin Devices tab. Nothing here holds an address.

### 0024_alerts.sql (settings, events, state)

```sql
-- Everything off by default (all 0), no row = all off. Settings belong to the sync group.
CREATE TABLE alert_prefs (
  sync_id   TEXT PRIMARY KEY REFERENCES device_syncs(id) ON DELETE CASCADE,
  email_on    INTEGER NOT NULL DEFAULT 0,   -- the channel switches
  push_on     INTEGER NOT NULL DEFAULT 0,
  me_person_id INTEGER REFERENCES people(id), -- optional "this is me" (the person's own entry in the people list); needed for the two "about me" switches
  a_photos    INTEGER NOT NULL DEFAULT 0,   -- all new photos
  a_me_tagged INTEGER NOT NULL DEFAULT 0,   -- I was newly tagged (needs me_person_id)
  a_tags      INTEGER NOT NULL DEFAULT 0,   -- someone in a group I follow was tagged
  a_answers   INTEGER NOT NULL DEFAULT 0,   -- (a) answers to my questions and requests
  a_about_me  INTEGER NOT NULL DEFAULT 0,   -- (b) questions and requests on photos I am in (needs me_person_id)
  a_mine      INTEGER NOT NULL DEFAULT 0,   -- (c) questions and requests on photos I uploaded
  a_admin     INTEGER NOT NULL DEFAULT 0,   -- admins only: other admin news, debounced (4.2a)
  a_urgent    INTEGER NOT NULL DEFAULT 0,   -- admins only: security events at once, access requests at once, grouped (4.2a)
  a_all_asks  INTEGER NOT NULL DEFAULT 0,   -- (d) every new question and request (any member)
  updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
-- Who this device follows. kind: person | group | rule. ref: person id, saved-group id, or JSON rule (cleanRule form).
CREATE TABLE alert_follows (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  sync_id  TEXT NOT NULL REFERENCES device_syncs(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL CHECK (kind IN ('person', 'group', 'rule')),
  ref        TEXT NOT NULL,
  label      TEXT,                          -- "Jill and her descendants", for the screen only
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX alert_follows_sync group ON alert_follows(sync_id);
-- What each sync group has already been told about (the cursor that makes debounce, "collect what was missed" and one-alert-per-bulk work).
CREATE TABLE alert_state (
  sync_id        TEXT PRIMARY KEY REFERENCES device_syncs(id) ON DELETE CASCADE,
  event_cursor     INTEGER NOT NULL DEFAULT 0,   -- last alert_events.id handled
  photo_cursor     INTEGER NOT NULL DEFAULT 0,   -- last photos.id handled
  last_alert_at    TEXT,                         -- when we last sent anything
  consecutive      INTEGER NOT NULL DEFAULT 0    -- alerts sent without a visit in between    -- alerts sent without the person visiting (for a gentle give-up, see 4.4)
);
-- Quick alerts (4.2a): one row per sync group and class ('security' or 'access'): the cursor, the coalescing window and the daily cap.
CREATE TABLE alert_urgent_state (
  sync_id   TEXT NOT NULL REFERENCES device_syncs(id) ON DELETE CASCADE,
  class     TEXT NOT NULL CHECK (class IN ('security', 'access')),
  cursor    INTEGER NOT NULL DEFAULT 0,
  last_at   TEXT,
  day       TEXT,
  count     INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (sync_id, class)
);
-- Facts, not recipients. (device_id here is the device that caused the event or, for an answer, the asking device; it is mapped to its sync group at send time.)
-- Written by the places in section 4.1; pruned after 60 days.
-- Written by the places in section 4.1; pruned after 60 days.
CREATE TABLE alert_events (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  kind       TEXT NOT NULL,       -- tag | ask | answer | access | admin | newdev | elevate | badlogin
  detail     TEXT,                -- urgent events only: a coarse class such as 'Android phone'; never an IP or user agent
  sent_at    TEXT,                -- urgent events only: NULL until sent (the sweep retries)
  photo_id   INTEGER,
  person_id  INTEGER,             -- for tag
  device_id  TEXT,                -- who it is for (answer), or who caused it
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX alert_events_id_kind ON alert_events(kind, id);
-- Site-wide on/off and debounce days live in the existing `settings` table: alerts_enabled ('off' default), alerts_debounce_days (default 7, 1 to 30).
```

`alert_prefs` and the others are **never joined** by `/api/admin/devices` (which selects named columns from `devices`), the edit log, `GET /api/export`, `scripts/archive.mjs` or `scripts/local-copy.mjs` (check: add `alert_*`, `mail_*` and `push_*` to the local-copy script's skip list; see 6.1).

### 0025_alert_email.sql (the address, separate and minimal)

```sql
-- At most one address per sync group, and an address belongs to one sync group at a time (unique hash).
CREATE TABLE alert_email (
  sync_id    TEXT PRIMARY KEY REFERENCES device_syncs(id) ON DELETE CASCADE,
  requested_by TEXT,                    -- the device that asked (the confirmation code only works from it)
  email_enc    TEXT NOT NULL,           -- AES-GCM(ALERTS_KEY, address): a database dump or backup alone reveals nothing
  email_hash   TEXT NOT NULL,           -- HMAC-SHA256(ALERTS_KEY, lower(address)): lookup and rate limit only
  code_hash    TEXT,                    -- SHA-256 of the 6-character code (the code itself is only in the email)
  code_expires TEXT,                    -- 5 minutes after it was sent
  attempts     INTEGER NOT NULL DEFAULT 0, -- wrong tries; 5 kills the code
  confirmed_at TEXT,
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX alert_email_hash ON alert_email(email_hash) WHERE confirmed_at IS NOT NULL;
CREATE INDEX alert_email_pending ON alert_email(code_expires) WHERE confirmed_at IS NULL;  -- unconfirmed rows are deleted by the daily cleanup
-- "Never email this address" (unsubscribed, or bounced hard). Hash only, so deleting my address doesn't let someone re-add me.
CREATE TABLE alert_suppressed (
  email_hash TEXT PRIMARY KEY,
  reason     TEXT NOT NULL,             -- unsubscribed | bounced
  at         TEXT NOT NULL DEFAULT (datetime('now'))
);
-- Sliding-window counters for the confirm endpoint (per address hash and per IP), small and self-pruning.
CREATE TABLE alert_throttle (key TEXT NOT NULL, at INTEGER NOT NULL);
CREATE INDEX alert_throttle_key ON alert_throttle(key, at);
```

Notes:
- Why encrypt: the owner's rule is "never public"; encrypting with a Worker secret (`ALERTS_KEY`) means `wrangler d1 export` backups, the local copy script and any leaked dump carry no addresses. A hash alone can't be used to send, so we need the ciphertext; decrypted only inside the sender.
- Why a hash lookup: for "move my alerts here" (3.4), for the unsubscribe suppression list, and for the per-address rate limit. HMAC with the secret (not a plain hash) so small address lists can't be guessed from a dump.
- `alert_suppressed` keeps *only* a hash. Unsubscribe-by-link works without the device ever signing in.
- Reuse `login_attempts`? It is IP-and-time only; a dedicated table keeps keys readable. Pruned by the daily cron.

### 0026_push_subscriptions.sql

```sql
CREATE TABLE push_subscriptions (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id   TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  endpoint    TEXT NOT NULL UNIQUE,     -- a capability URL: never returned by any route, never logged
  p256dh      TEXT NOT NULL,
  auth        TEXT NOT NULL,
  ua          TEXT,                     -- short browser label for "this phone", no more
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  last_ok     TEXT,
  fail_since  TEXT
);
CREATE INDEX push_device ON push_subscriptions(device_id);
```

### 3.4 Device sync (grouping a person's devices, and switching phones), without accounts

A device is a browser; a new browser is a new device and starts with nothing. **Device sync** puts one person's devices in a *sync group*. A sync group shares (a) the alert settings: switches, follows, one email, one debounce, and (b) **one name on the leaderboard** (3.5). It never shares permissions, upload rights, sign-in or the edit-log author name: an Android phone approved as *Contributor* and a laptop approved as *View only* stay exactly that, and the edit log keeps showing which device (and which typed name) made each change. **Every device has to prove it belongs** (a code from a device already in the group, or the confirmed email); the one exception is the admin's explicit grouping, which the people are told about and can leave.

The feature is called **Device sync** in the UI (More → *My devices*), not "alerts sync": it is useful with alerts off, so it is its own early PR (PR 1b) and the alerts build on it.

**Three ways in, all optional (a sync group of one is created the first time a device opens *My devices* or *Alerts*; the first two need no admin):**

1. **Pairing code (no email needed).** On a device already in the group: *My devices → Add another device* shows a code like `K7Q-2M9`. It works for **5 minutes**, once. On the new device (signed in as usual): *My devices → I have a code*, type it. Done: the new device shares the group's settings and leaderboard row. The code is 6 letters and digits (no 0/O/1/I/L), stored only as a hash. Wrong guesses are limited: 5 per device an hour, 20 per address a day. About 30 bits of code plus 5-minute life plus these limits makes guessing hopeless; the security review checks it.
2. **Same email (for when the old device is gone).** On the new device the person types their email. A 6-character code is mailed. They type it in the site (same 5 minutes, 5 wrong tries kill the code). That proves they own the mailbox. If that address already belongs to a group, the screen then says: "This address already gets alerts for your *Android phone* (seen 3 days ago). Join it?" On yes, the new device joins and takes that group's settings. If it had settings of its own, they are replaced (the screen says so first). Example: Ann loses her old phone, installs the site on a new one, types her email and the code, taps *Join*. Her alerts and leaderboard row carry on.
3. **Admin groups them (force).** Admin → Devices: tick two or more browsers, **Treat as one person** (alerts and leaderboard). The admin sees device names and last-seen only, never an address. Also **Separate** per device. A device grouped this way shows "Your admin has put this browser together with your *Android phone* (alerts and leaderboard)" with a **Leave** button (the person can always step out of a forced group, and the admin's action is not hidden from them). If two merged sync groups both have a confirmed email, the admin-forced merge keeps **neither** (both addresses are deleted and the people are told to re-add, so an admin click never moves a mailbox into someone else's hands); if only one has an email it stays with the sync group.

**What members of one sync group can do:** change the switches and follows, add or **delete the email**, turn their own push on or off (push subscriptions stay per device), remove *themselves*. They **see only the masked hint** (`j***@g***.com`), never the address. A member can't remove another member (only themselves or the admin can), and a device cannot be in two sync groups (the first wins; joining another means leaving the first, which the screens spell out).

**How a sync group behaves when sending (section 4.2):** one email per sweep (not one per device), one debounce clock whose "last visit" is the **latest `last_seen` of any member** (opening the site on the laptop quiets the phone), push to **every member that has a subscription** (collapsed with `Topic`, so the same alert doesn't buzz twice in the same place). "An answer to my question" goes to the asker's sync group, so it reaches whichever of the person's devices they are using.

**Limits and housekeeping:** at most 8 devices per sync group; removing a device (admin) or the device's cascade removes its membership; the last member leaving deletes the sync group (and so its prefs, follows, address and state). Pairing codes and unconfirmed addresses are pruned daily.

**Why this beats "one email per device":** no duplicate mails when someone has a phone, a laptop and the Home Screen app (a likely case on iOS, whose installed app is probably a separate device); no need to re-set switches on each device; and it is a natural place to hang a future sign-in (#5) without building accounts now: an OAuth identity could later attach to a sync group.

### 3.5 One person everywhere: leaderboard, stars, "mine"

Goal: one person with several devices counts as **one** (leaderboard, stars, thumbs, "added since my last edit", "my questions"). The edit log keeps the name typed on each device, so history stays true; only the counting is merged.

**Who is the same person** (the "person key" of a device), in this order:
1. The device is in a **sync group** → that group.
2. Otherwise, its name matches (same letters, ignoring capitals and spaces at the ends, as the leaderboard does today) the name of a member of **exactly one verified group** → that group. *Verified* = the group has a confirmed email. The verified person "consumes" every other device with the same name.
3. Two verified groups with **different** emails share the name → they stay separate, and so do unverified devices with that name (they keep the plain name key).
4. Otherwise the plain name key, exactly as today.

Examples:
- Sam's phone and laptop are paired. The laptop is called "Sam", the phone "Sam's phone". One leaderboard row, "Sam".
- A third, unpaired tablet is also called "Sam". If Sam's group has a confirmed email, the tablet is counted as Sam. If not, it is counted by name and, because the name is the same, also lands in the "Sam" row, as it does today.
- Two different verified Sams (different emails): two rows. The unpaired "Sam" tablet stays a third, separate row.

**Warning when a name is taken.** When someone types a name (first sign-in, or later in their profile) and a verified person already has it, the screen says: "Someone with a verified email already uses *Sam*. If that is you, join them in **My devices** (add your email). If not, pick another name, or your work will count as theirs." It never blocks. (Names are already visible in the site, so this reveals nothing new. Impersonation by name is no worse than today.)

**Name shown** on the leaderboard: the group's optional "show me as…", otherwise the most recently active member's name.

**What each piece needs** (checked in code during PR 1b and PR 8; I have not read every file):
- Leaderboard (`leaderboard()` in `src/people.js`) and "added since my last edit" (`uploadedSince` in `src/photos.js`): group by the person key. Easy, PR 1b (sync groups) and PR 3 (verified claim).
- Stars, thumbs-down, "my questions and requests" (`who` text in `src/collections.js`, `src/requests.js`, `src/questions.js`): the tables also store `device_id`, so "mine" and "number of voters" can be worked out from the person key of the device. No data migration, but the stored counters on `photos` (`stars`, `downs`, `requests`) must be recounted when membership changes. **PR 8, its own PR**, with tests.
- Cache: the key map (device → key) is built in one query and cached 5 minutes; membership changes clear it and the leaderboard cache.

**Privacy:** only counts merge. Nobody but the admin (on the Devices tab) sees which devices belong together, and members see their own group's device names.

## 4. Triggers, sending, debounce, abuse

### 4.1 What fires an alert, and where

Hooks are **one cheap `INSERT INTO alert_events` inside an existing batch**, or nothing at all. They never send anything inline and never fail the user's action (wrap so an alerts problem can't break an upload or edit).

| Alert | Source of truth | Hook |
|---|---|---|
| **All new photos** | `photos` itself: count rows with `id > photo_cursor`, not in Trash. | **No hook.** The sweep reads the photos table. Bulk uploads cost nothing extra. |
| **Someone in a group I follow is tagged** (also **I was newly tagged**, same events) | `alert_events(kind='tag', photo_id, person_id)` | **Fires only for a tag a person has made or confirmed and that is *accepted*,** never for a proposal. Two hooks: (1) `applyPhotoEdits` in `src/edits.js`, **only when the edit's status is `accepted`** (`editStatus(device)`), one event per id added to the photo's people (this includes a person who is created by tagging them, `createPerson` / `resolveNewPeople`); (2) the admin's accept action in `src/admin.js` (`deviceAction` with `status = 'provisional'` becoming `accepted`), one event for each `people` edit that is accepted, with the ids that edit added. **No event** for: provisional edits (untrusted browser, until accepted), face-match suggestions and guesses (a `faces` row that isn't confirmed by naming it), a face merely detected or rejected, `recomputePhotos` after a revert or trust change (a revert is not a new tag), a person merge (`mergePeople` moves existing tags), GEDCOM import or reindex. Face naming counts **only** through the people edit it produces (person-confirmed), which goes through hook (1). **Checked again at send time:** the photo is live, the person is still in `photo_people`, and `provisional_json` has no pending `people` entry. |
| **I was newly tagged** | the `tag` events, `person_id = me_person_id` | Same hooks and rules as the row above (accepted tags only); "me" is the person the sync group picked as *this is me*. Not sent for a tag the group's own devices made (no alerts about your own actions). |
| **Questions and requests** (four opt-ins, section 4.1a) | `alert_events(kind='ask', photo_id, device_id=asker)`, plus `kind='answer'` | `addRequest` and `setRequestState` in `src/requests.js`, `ask` in `src/questions.js`; answers from `answerStatements` (question closes) and `betterCopyDone` / `setRequestState` (request done). One tiny insert in the existing batch. |
| **Admin: new access request** | `alert_events(kind='access')` | `requestAccessRoute` in `src/access.js` after the insert. A **quick alert** (4.2a): the first goes at once, others arriving within 10 minutes are grouped into the next hourly email; links to `#/admin/access`. Counted from `devices.status='requested'` at send time, so ones approved meanwhile vanish. |
| **Admin: other news** (debounced, `a_admin`) | `alert_events(kind='admin')` | Photos flagged for deletion, a request waiting over 7 days, and new family browsers while the site is in auto trust mode (D16). In manual trust mode a new browser is a quick alert instead (4.2a). |

"Requests for data" (issue text) = the **Requests** page items (better copy / keep) and the **Questions** (date, people, place…). Both are covered above.

### 4.1a Questions and requests: four separate opt-ins, and who may hear what

Everything is off by default, **including all four of these**. Turning on *Email* or *Phone notifications* (the channel) does **not** turn on any "what" switch: after confirming an address the screen shows the channels on and every "what" switch off, with one plain line "Nothing selected yet: you won't get anything until you choose what to hear about." (Decision: no implied defaults; this keeps the owner's rule that each alert type is an explicit choice. A channel with no "what" selected sends nothing.)

| Switch | Who hears | When it fires | Needs |
|---|---|---|---|
| **(a) Answers to my questions and requests** (`a_answers`) | only the sync group of the **asker** (the device that asked; `photo_questions.device_id` and `photo_requests.device_id` already exist) | one of my questions was answered (the detail was filled in), or a request I made was marked done (better copy uploaded, "found") | nothing |
| **(b) Questions and requests on photos I am in** (`a_about_me`) | a sync group whose `me_person_id` is currently tagged on the photo | someone asks a question or makes a request about that photo | *This is me* chosen |
| **(c) Questions and requests on photos I uploaded** (`a_mine`) | the sync group of the photo's `uploaded_by` (or `replaced_by`, the one who put the current file there) | same | nothing |
| **(d) Every new question and request** (`a_all_asks`) | any member who turns it on (the site already shows them a badge for this) | same, for any photo | nothing |

**A request never reveals more than the recipient could already see in the site.** Today `openRequests` and `photoQuestions` show every open request and question on a photo to every signed-in non-viewer browser, and any member can open any photo; viewers (share links, public view, view-only approvals) see none. So the rules are:
- Only **members** (non-viewer devices, `requireMember`) are ever recipients; the sweep re-checks the device status when it sends (a blocked or removed device is skipped at once).
- The recipient test is evaluated **at send time against the current photo**: still not in Trash, still tagged with me (b), still uploaded by me (c). Something undone (withdrawn request, reverted tag) drops out.
- The message states **kind and count, never the content**: "Someone asked for a better copy of a photo you uploaded", "Someone asked a question about a photo you're in" ("2 photos"). No asker name, no note text, no caption, no field wording beyond the kind, and the link goes to the photo, where the existing in-site rules decide what is shown.
- **No alerts about your own actions** (the asker's own sync group is excluded from (b), (c), (d)).
- (d) is open to every member: every member can already see all open requests and questions on any photo, and the badge at the top of the page counts them.
- A message when a photo has **missing details** at upload is **not** an alert (uploaders are expected to fill in what they know). A "new photo needs details" alert for uploaders is a possible future option.
- A link to the photo is built from the photo id only and works only for signed-in members; the photo itself is never in the message.

### 4.2 The sweep (cron) and quiet period

- **One cron per site, hourly** (`17 * * * *`), replacing today's daily entry (`17 3 * * *`). Each run does the **ordinary sweep**, retries any quick alert that failed (4.2a), and at 03:xx UTC also runs the daily jobs that exist today (`share.cleanup`) plus ours (delete old events, expired codes, dead push rows, throttle rows). One entry per site keeps us far from any cron-trigger limit (not verified, I recall 5 on Free). Existing sites must change the cron line in their Wrangler config; `scheduled()` branches on `event.scheduledTime`.

- **Fast exit:** the first statement is `settings.alerts_enabled`; off (the default) returns at once. Next, one query: any device with a channel on? None → return. So an unused feature costs one or two tiny reads an hour.
- **Quiet period: ignore uploads for 30 minutes.** The sweep skips photos uploaded in the last 30 minutes, so a long upload is not announced half-way; the next sweep counts them. 400 photos at 10:00 = one line, "400 new photos", at the 11:00 sweep.
- **A visit cancels what you already saw.** Anything that happened **before the group's latest visit** (the latest `last_seen` of any member) counts as seen and is not mailed. Example: Bob uploads 40 photos at 10:00; Ann opens the site at 10:20; the 11:00 sweep finds nothing new for Ann. If Bob uploads 5 more at 10:50, those are after her visit, so they are counted at the 12:00 sweep (30-minute quiet period first). This applies to every ordinary reason (tags, answers, asks), not to quick alerts. `last_seen` is only refreshed every 10 minutes, so an occasional extra email is possible; that is fine.
- **Per sync group (eligible = alerts on, channel confirmed, switches on, debounce open):**
  1. Read `alert_prefs`, `alert_state`, and the latest `devices.last_seen` of the sync group's members.
  2. **Debounce:** send only if `last_alert_at IS NULL`, **or** the members' latest `last_seen > last_alert_at` (the person came back on any device; `loadDevice` already refreshes `last_seen` every 10 minutes, and opening the notification does too), **or** `now - last_alert_at >= X days` where X = `settings.alerts_debounce_days` (admin-set, **default 7**, allowed 1–30).
  3. Compute what is new since the **later** of the cursor and the group's latest visit, for the switches that are on (below). Nothing → stop. (The cursors only move when a message is sent or a visit passes them.)
  4. Build **one** message (email and/or push), send, then in one batch set `last_alert_at = now`, move the cursors to what was examined, `consecutive += 1`. When `consecutive` reaches **4** the message is the last one: it adds "You haven't visited since the last few emails. You won't get more until you visit." and nothing more is sent until the next visit resets `consecutive` to 0.
  5. While debounced nothing moves: the cursors stay put, so the next message automatically summarises **everything missed**, nothing is dropped, and no per-recipient queue rows are needed.
  6. After a visit (`last_seen > last_alert_at`) the next qualifying event is sent at the next sweep, and `consecutive` is reset to 0.
- **One scope for the debounce:** across all *ordinary* alert types and both channels (the issue's "simplest model": one "you have updates" message). **Owner decision (2026-12-09): admin alerts share the same debounce by default.** The one exception is the small set of **quick alerts** for admins (4.2a), which skip the debounce, are opt-in and off by default, and never reset or use up the ordinary debounce.
- **Computing "tagged in a group I follow":** for each follow, resolve with `peopleInRule` / `peopleInGroup` (the same functions the gallery filter uses), take the union into a Set, one `linkIndex` query shared across all devices in the sweep (cache it for the run). Count distinct `photo_id` in `alert_events(kind='tag')` after the cursor whose `person_id` is in the Set and whose photo is still live and still tagged with that person. Cap each follow's resolution at the family's size (a few hundred people), so a sweep over ~100 sync groups is a bounded number of D1 reads. Process sync groups in small batches (e.g. 25 per sweep invocation, oldest `last_alert_at` first) so one sweep can't exceed Workers limits; the next hour continues.
- **What the message says (decided by the owner 2026-12-09): very limited.** It lists the **reasons** it was sent, each with a count, and links to the right place. Nothing else.
  - **Format:** rich text, as **both parts**: a plain-text part and a small HTML part (inline CSS, one column, max 560 px, no web fonts, works with remote images blocked), plus the **site's icon** at the top (the site's existing public icon, `https://<site host>/api/app/icon-192.png`, plain `<img>` with `alt` = site title; no tracking pixel, no per-recipient URL, no attachment). The subject is `<site title>: something new` (fixed, no counts of anything private).
  - **Reasons catalog** (one line each, singular and plural, only those with a count > 0; wording is a fixed template, no stored text is ever placed in it):
    | Reason line | Link |
    |---|---|
    | "You were newly tagged in a photo" / "…in 3 photos" | the photo if exactly one; else the gallery filtered to *me*, newest added first |
    | "People you follow were tagged in 3 photos" (no names; follows are in the app) | the photo if one; else the gallery filtered by that follow when there is one, otherwise the newest-added list |
    | "12 new photos" | the photo if one; else the gallery's *added since* view |
    | "Your question about a photo was answered" / "3 of your questions or requests were answered" | the photo if one; else the Photos page, which already shows "your question was answered" |
    | "Someone asked for a better copy of a photo you uploaded" / "…2 photos you uploaded" | the photo if one; else the gallery filtered to photos I uploaded with open requests |
    | "Someone asked for help with **when** / **who** / **where** / the caption / the tags of a photo you uploaded" (one fixed template per field, grouped: "…asked for help with 3 photos you uploaded") | the photo if one; else the gallery filtered to my uploads with open questions |
    | The same two forms for "a photo you're in" (switch b) | same pattern |
    | Admin: "1 person is waiting for access" | `#/admin/access` |
    | Admin: "3 new questions or requests" | the Requests page |
  - **"Exactly one" rule:** each line links straight to the photo when its count is exactly one photo (several people asking about the same photo count as one photo), otherwise to the filtered list or page. A message with one reason and one photo is one tap from the picture.
  - **Links are always the site's own:** `https://<site host>/#/…`, built from a fixed table of route templates plus integer ids and fixed filter keywords; never from stored text; **no click-tracking or redirect service**; the host comes from configuration, never from the request or the data.
  - **No names except the recipient's own:** an optional "Hi <name>," using the sync group's display name (HTML-escaped; plain-text part untouched; capped at 40 characters, control characters removed). No photographed person, uploader, asker, follower name; no caption, place, date, tag, note, album or file name; no thumbnails or any other image; no count that would identify a person ("you follow 2 people", never which).
  - **Footer, four links** (plain text part: the same, with the URLs written out):
    1. **Change email notifications** → the site's Alerts screen (`#/alerts`; the person signs in as usual).
    2. **Unsubscribe from all email** → one click, no sign-in: turns email off. **The address stays** (it is still useful to prove it's you when joining another device, 3.4), and the other switches and push are untouched. This is also the `List-Unsubscribe` target, so Gmail's own *Unsubscribe* button does the same; it never deletes anything.
    3. **Turn off this type** → one small link at the end of **each reason line** ("You were newly tagged in 2 photos. Turn off"). One click turns off just that switch. (A message can carry several reasons, so "this type" is per line.)
    4. **Remove my details from the site** → opens a page that asks "Delete your email address and your alert settings?" with one button. This one **deletes** (address, switches, follows) and needs that press, so a mail scanner or a stray tap can't do it.
    Also: "You get this because you turned on alerts on this site." The site title and icon come from the same settings as the installed app.
  - **Push uses the same reason list in short form:** title = the site's short name, body = the lines joined with " · " (cut at about 90 characters, most important first: answers, then tagged, then asks, then photos), tap = the one link if the message has a single line with a single target, otherwise the site's home. No icon is attached beyond the app's own (the notification icon is the installed app's).
  - That settles the issue's privacy question "emails should not leak photos or names to people without access": an email is a nudge to sign in, not a copy of the site, and **nothing in it can be read by someone who isn't the recipient mailbox beyond "the site has something for you"**.

### 4.2a Quick alerts for admins (they skip the debounce)

Two kinds, one opt-in switch for admins, **off by default**: *"Tell me quickly about security events and access requests"* (`a_urgent`). Shown only to groups with an admin device; checked again at send time.

| Event | When it is sent |
|---|---|
| A browser gained admin rights (`elevate()` success, or `login()` with the admin password) | **At once** (seconds) |
| A burst of wrong passwords (5 wrong tries from one address in 15 minutes, counting wrong admin passwords) | **At once**, once per burst |
| A **new browser signed in** while the site is in **manual trust** mode (it arrives as *untrusted*, waiting for you) | **At once** |
| A **new access request** | **At once** for the first one. More that arrive within the next 10 minutes wait and go out together at the next hourly run (or at once if 10 minutes have passed). Example: 3 people ask within a minute → one email now ("1 person is waiting") and one at the next hourly run ("2 more"). The admin's badge in the site is always instant. |
| A new browser signed in in **auto trust** mode (a relative's new phone: routine) | Ordinary, debounced (`a_admin`): "2 new browsers signed in" |
| Photos flagged for deletion; a request waiting over 7 days | Ordinary, debounced (`a_admin`). |
| A device blocked or removed, a trust change | Not alerted (the admin did it; the Devices tab shows it). |

**How they are sent.**
- **At once:** the sign-in code calls `ctx.waitUntil(sendQuick(env))` right after it records the event. (`login()` and `elevate()` are called without `ctx` today; we pass it through.) Seconds, no waiting.
- **Grouped:** while the 10-minute window is open, new events are only recorded; the hourly run sends them in one email.
- **Retry:** if a send fails, the event stays unsent and the next hourly run tries again.
- One code path: `sendQuick` is the same function in both cases.

**Flood safety:**
1. Event rows are tiny and hold **no address, IP or user agent**: `alert_events(kind='newdev' | 'elevate' | 'badlogin' | 'access', detail, sent_at)`; `detail` is a coarse word from a fixed list (`Android phone`, `iPhone`, `Windows computer`, otherwise `device`).
2. At most one event per kind per source per minute (a bad-login burst is one event per address per hour, the address hashed with the secret, never stored).
3. **Coalescing:** after a quick message, the next one waits **10 minutes** (same for both classes; a claim with one conditional `UPDATE` on `alert_urgent_state`, so two requests can't both send). The next message carries a count.
4. **Daily cap:** at most **5 quick messages per group per UTC day per class** (security and access are counted separately, so an access flood can't use up the security messages). Over the cap, events are still recorded and appear in the next ordinary message. **Admin rights are never capped.**
5. **Circuit breaker:** over 20 quick events in an hour from any source → one summary email, then silence until the hour ends.
6. Quick messages do not touch the ordinary debounce (`last_alert_at`, cursors); the debounce never delays them. Visits do not cancel them.
7. Same channel rules as all mail: confirmed address or a push subscription, unsubscribe links.

**What a quick message says** (fixed templates, same rules as 4.2): subject `<site title>: security notice` (access requests: `<site title>: access request`); lines like "A new browser signed in (Android phone)", "A browser was given admin rights (iPhone)", "5 wrong passwords were tried", "3 people are waiting for access"; time in UTC to the minute; one link to Admin → Devices or Admin → Access requests. **No IP address, location, user agent string, typed name or password hint.** The admin sees details inside the site. You still get the message about your own new browser (it is not in your group yet): that is how you confirm it was you.

### 4.3 Floods and cost protection

- Per sync group: at most one ordinary message per sweep (hourly); enforced by the debounce, with `last_alert_at` set in the same batch as the send.
- Global cap: a site setting `alerts_max_per_run` (default 100) and `alerts_max_per_day` (default 300); beyond it the sweep stops and logs one line. Protects the Cloudflare daily limit and the bill if something goes wrong.
- Event volume: `INSERT` of one row per *added* tag; a 100-photo bulk tag edit is at most 100 × (people added) rows, pruned at 60 days; a GEDCOM import doesn't touch `photo_people`, so it creates none. Merge-people and reindex create none.
- Bulk uploads and imports produce **one** alert by construction (cursor on photo id plus the 30-minute quiet period; no per-photo event).
- Alerts for a *revert* or the Trash never fire (verified against current state).
- A sync group that never visits again: after 4 alerts in a row without a visit, nothing more is sent until it visits. The 4th message says so (4.2). Push likewise.

### 4.4 Endpoints (all new, small)

Signed-in device routes (`requireDevice` + `requireMember`; viewers are refused): `GET /api/alerts` (my prefs, my follows, whether an address is on file and confirmed, and **never the address itself**; show only a masked hint like `j***@g***.com`, produced server-side, because the person should be able to tell which address is on file), `POST /api/alerts` (switches), `POST /api/alerts/follows` (add, remove; limit 20), `POST /api/alerts/email` (send me a code), `POST /api/alerts/email/confirm { code }`, `POST /api/alerts/email/delete` (delete my email), `GET /api/alerts/devices` (names and last-seen of my sync group's devices, no more), `POST /api/alerts/pair/start` (show a code), `POST /api/alerts/pair/join { code }`, `POST /api/alerts/leave`, `POST /api/alerts/push` (store subscription), `POST /api/alerts/push/delete`, `POST /api/alerts/test` (send me one test now, rate-limited 3/day, bypasses the debounce but not the confirmation).

Admin: `POST /api/admin/alerts/group { device_ids }` and `POST /api/admin/alerts/separate { device_id }` (Devices tab), `GET/POST /api/admin/alerts` (global on/off, debounce days, caps; provider status: provider name, `from` address, "last send OK/failed at", never any address list) and a counts-only summary ("devices with email: 7, with push: 5, unconfirmed: 1"). **No endpoint lists who has which address**, not even for admins.

Public (no sign-in; the link's signature is the credential): only the unsubscribe links: **Unsubscribe from all email**, **Turn off this type**, **Remove my details** and the code mail's **Never email me**. Each link carries a signed token (below). A GET shows a one-button page and a POST acts, so mail scanners that open links change nothing. The mail provider's one-click `List-Unsubscribe-Post` request has no custom header, so that one POST route sits outside the usual `x-requested-with` check; it can only turn off the token's own email (never delete).

The links are pages of the site itself (`https://<site host>/#/alerts/unsub?t=…`) that call `/api/alerts/public/*`; no new `run_worker_first` entry is needed. There is **no confirmation link**: confirming is typing the 6-character code (4.5).

### 4.5 Codes, tokens and abuse protection

- **One kind of code for pairing and for email:** 6 characters from a 31-character alphabet (no 0, O, 1, I, L), shown as `K7Q-2M9`; **valid 5 minutes, once**; stored only as a SHA-256 hash. Email codes also die after **5 wrong tries**. The email code only works from the device that asked for it (`requested_by`). No confirmation links at all, so no prefetch problem and no open-redirect surface.
- **Unsubscribe links** carry a signed token (`HMAC(ALERTS_KEY, purpose | sync_id | email_hash [| switch])`), no stored row, no address inside. Purposes: `all`, `remove`, `type` (with the switch name), `never`. Works forever; idempotent. Keep `ALERTS_KEY` stable (changing it breaks old links).
- **Rate limits on "send me a code"** (the mail-bomb vector: someone types a stranger's address):
  - per device: 3 a day, 1 per 10 minutes;
  - per address (`cf-connecting-ip`, as `login_attempts` does): 10 a day;
  - per address typed (hashed): 2 a day, 1 per 30 minutes, whoever asks;
  - a site-wide daily cap on code mails (`alerts_max_per_day`);
  - one pending address per group (a new one replaces it);
  - an address on the `alert_suppressed` list never gets a code. The answer is the same every time ("If that address is valid, a code is on its way"), so it never reveals who is subscribed.
- Only a **signed-in, non-viewer device** may ask (no anonymous mailer; share-link viewers, public viewers and request-access browsers can't).
- **Address checks:** one address, at most 254 characters, simple structure, no control characters or line breaks (header injection), trimmed and lower-cased, no `,` `;` `<` `>` or spaces. Sent only in the API's `to` field.
- The code email: "Your code is K7Q-2M9. It works for 5 minutes. If you didn't ask for this, ignore it." plus **Never email me** (adds the address's hash to `alert_suppressed`).
- **No other mail ever goes to an unconfirmed address** (the sweep joins on `confirmed_at IS NOT NULL`; there is a test).
- **Unsubscribe from all email** only turns email off and keeps the address; a confirmed address with email off still gets a **code** when its owner asks for one in the site (joining a device). **Remove my details** deletes the address, switches and follows (no hash kept, so the person may add it again later). **Never email me** keeps only the hash and also blocks codes.

## 5. UI

Phone first. Look at existing screens (`public/js/admin-page.js` tab pattern, `app.js` nav) when building; below is the intent.

- **Where:** one small **Alerts** screen (`#/alerts`), from More (where Admin lives on phones) and from the user's menu on desktop. Top to bottom:
  1. **"This isn't a newsletter."** Three plain lines, before any email is typed: "Everything is off until you turn it on. After one message you get no more until you visit again, or 7 days pass. Your email is kept encrypted and used only to send these messages and to check it's you when you add another device. Nobody can see it, not other family and not the admin. You can turn the emails off, or delete it, any time." (The 7 is the admin's setting. The line shows even when no email is set, so people know before they type.)
  2. **How:** *Email* (shows "Add my email"; then "Type the code we sent"; then "On, j***@g***.com" and **Delete my email**) and *Phone notifications* (the permission step, with the iPhone note).
  3. **What**, all off until chosen, one short plain line each:
     - *New photos*;
     - *Someone in a group I follow is tagged* (follow picker: "Add a person", "Add a group…" from saved groups, and the Family page's choices *and descendants*, *whole tree*; chips with ✕);
     - *I'm newly tagged in a photo*; *Questions and requests on photos I'm in* (both need "This is me", offered only once the email is confirmed, **one person only**, changeable any time);
     - **Questions and requests**, in a small block: *Answers to my questions and requests*; *Questions and requests on photos I uploaded*; *Every new question and request*;
     - admins only: *Other admin news*; and, in its own block, *Tell me quickly about security events and access requests*.
     When a channel is on and nothing is chosen: "Nothing selected yet. You won't get anything until you choose."
  4. *Send me a test*, and a link to **My devices** (Device sync).
- **Why the "not a newsletter" box is first:** the question people have is "what am I signing up for?" It must be answered before the email field, not after.
- **Is the email only a hash?** No. We can't send mail to a hash, so it is stored **encrypted** (AES-GCM with a site secret) plus a separate keyed hash for lookups. Nobody using the site can see it, including admins (no screen, API or export has it; the person sees only `j***@g***.com`). Honest limits: the site's owner, who holds the secrets and the Cloudflare account, could in principle decrypt it, and Cloudflare (the mail sender) sees it when sending. The Help page says so in one sentence.
- **First-run prompt (recommended, you can veto):** no pop-up. One quiet line at the top of the home page, shown **once**, after the person has used the site for 7 days and only if the admin has turned alerts on: "Want an email when new photos arrive? (optional) [Set up] [No thanks]". Either button hides it for good (kept in `localStorage`, with a fallback if storage fails). No badge, no repeat.
- **Admin side** (Admin → Settings or a new small *Alerts* subtab): global on/off (default off), debounce days (default 7, 1 to 30), caps, **mail status** (see PR 2: provider name, from address, last result, and a plain message if Cloudflare ever refuses because of the plan), **Send a test** to the admin's own confirmed address and **Send a test to another address** (any address the admin owns; see 1.5), push key status (VAPID configured? yes/no), counts only.
- **The dot/bell for admins:** the admin already gets the count badge and the red dot from `access_waiting` (in `meInfo`, `app.js`, `admin-page.js`). Generalise it to `admin_waiting: { access, flagged, untrusted }` (summing into the same badge) so the in-site nudge works for **everyone** whether or not they turned alerts on. The email/push alert links to the specific tab (`#/admin/access`).
- **Help page:** a section in `public/help/` and the About text: what is sent, that nobody can see your address, how to delete it, the iPhone Home Screen requirement.
- **Changelog:** `public/js/changelog.js` entry for each user-visible PR (CI warns otherwise).

## 6. Privacy and security review items

### 6.1 Emails never leak: places to check on every PR

- `src/admin.js` `listDevices`: selects explicit device columns; add a test that no `alert_*`/`push_*` data is joined or returned.
- Edit log (`edits.author_name`) and `/api/admin/edits`: unaffected; test that nothing about alerts is recorded there (alerts are not edits).
- `GET/POST /api/export` and `scripts/archive.mjs`: do not read the alert tables; add a test that fails if a column of any `alert_*`/`push_*` table appears in the export, and a static test that `archive.mjs`, `local-copy.mjs` and `smoke-test.mjs` don't mention those tables (or, for `local-copy.mjs`, that they are **skipped** when copying a live database to a laptop, since a local copy is a real family's data on a personal machine).
- `/api/boot`, `/api/me`: may carry only booleans (`alerts: { email: true }`) and the masked hint, never the address.
- Logs: `console.error` of a failed send logs the error code and device id, **never the address, the token or the subscription endpoint**. Do not log request bodies (already the repo rule).
- Backups: `wrangler d1 export` contains `email_enc` (ciphertext) and `email_hash` (keyed), plus `push_subscriptions.endpoint` in clear (it is a capability URL; low risk but note it; the export file is already treated as secret in the checklist).
- Deleting my email: deletes `alert_email` row and sets `email_on = 0`; the hash is kept in `alert_suppressed` **only if the person chose "never email me"**, otherwise nothing remains.
- Removing a device (admin) or purge: `ON DELETE CASCADE` removes its membership and push subscriptions; the last member leaving removes the sync group and with it prefs, follows, state and address; test that (D1 needs `PRAGMA foreign_keys` behaviour confirmed: see how `lifecycle.test.mjs` proves cascades today).

### 6.2 Security items

- **Message content is a closed set:** subject, reasons and links come only from fixed templates and integer ids (see 4.2); a unit test fails if a template takes any free-text argument other than the escaped recipient name. This is the guard behind "no names, captions or thumbnails".
- **Header injection:** the validator above, plus never building raw MIME; both adapters take structured fields. Subject is a fixed string per message type with a number inserted (integer-cast), never user text.
- **Open redirect / link safety:** every link in a message is built from `https://<configured host>` + a fixed set of path templates + integer ids. Host comes from `SITE_URL` var (or the request host at send-time in the confirm flow, validated against the Worker's own host), never from stored data. Notification click `url` is restricted to `/#/…`.
- **List-Unsubscribe:** `List-Unsubscribe: <https://…/unsubscribe?t=…>, <mailto:…>` only if the provider allows mailto (Cloudflare accepts either; https alone is enough) and `List-Unsubscribe-Post: List-Unsubscribe=One-Click`. Required by Gmail/Yahoo bulk-sender rules at volume (background knowledge); cheap to do right now.
- **CSRF and auth:** the new `/api/alerts*` routes sit behind `requireDevice`; the `x-requested-with` guard stays; only the one-click unsubscribe POST is exempt, as discussed.
- **Prefetch safety:** confirm action is POST, link click only renders.
- **Timing/enumeration:** confirmation endpoint returns identical responses whether or not an address exists, is suppressed or is on another device.
- **Cost abuse:** section 4.3 caps; the admin switch is off by default so a site that doesn't set up a mail provider never sends and shows "Email isn't set up on this site" with a clear admin hint.
- **Secrets:** `ALERTS_KEY` (32 random bytes, base64) and `VAPID_PRIVATE_KEY`, `RESEND_API_KEY` set with `wrangler secret put`; `.dev.vars.example` gets *names only*. `scripts/check-repo.mjs` already rejects private-key-looking text; do not commit a sample key.
- **Public repo hygiene:** no real domain, family name, address or Cloudflare account id in code, tests, docs or fixtures; tests use `example.com`, `person@example.test`; the `from` address and VAPID subject are vars in the owner's private `wrangler.jsonc` only. `wrangler.example.jsonc` carries commented examples with `example.com`. The `GUARD_FORBIDDEN_WORDS` check runs in CI.
- **Push payloads:** generic; endpoint never in logs; VAPID JWT audience = the endpoint's origin; expiry ≤ 12h.
- **Third-party exposure:** Cloudflare/Resend sees recipients; the push service (Google/Apple/Mozilla) sees an opaque encrypted blob and the endpoint. State both in the help text.
- **Test plan** (all `node --test`, in `test/alerts*.test.mjs`, style of `test/access.test.mjs` and `test/d1.mjs`):
  - `mail`: both adapters build exactly the request expected (fixture), reject CR/LF, strip unsafe headers; a fake provider records sends.
  - `confirm`: no mail goes to an unconfirmed address (sweep fixture); the code works once, only from the device that asked, only within 5 minutes, and dies after 5 wrong tries; rate limits per device, address and typed address; identical answers for known, unknown and suppressed addresses; viewers and `{ r }` refused; the unsubscribe links (all email, this type, remove my details, never) work with a bad, old and good signature; "Unsubscribe from all email" keeps the address, "Remove my details" deletes it only after the button press, and a GET never changes anything.
  - `debounce`: matrix of (never alerted / visited since / X days passed / not), held events folded into one message, cursors advance only on success; failure of a send doesn't advance.
  - `groups`: follow `descendants_of` includes a person added later; saved group; revert removes alert; merge doesn't fire.
  - `flood`: 400 photos → one message; bulk tag of 100 photos → one message; caps respected.
  - `messages`: build every reason line for every recipient class from a fixture whose people, captions, places, tags, notes, albums, file names, uploader names, asker names and device names are all unique marker strings; assert **none** of the markers appears in subject, text part, HTML part, headers or push body (the recipient's own display name is the single allowed exception and is escaped); only `https://<site host>/…` links from the route table; a photo link exactly when the count is one photo; the only `<img>` is the site icon with alt text; the plain-text part exists and carries every reason and link; a display name like `<b>x</b>` or with CR/LF is neutralised.
  - `privacy`: list of all routes' responses never contains the test address (a recursive scan of JSON responses in a full-flow test, including admin routes and export); export columns; masked hint format.
  - `webpush`: RFC 8291 Appendix A vector; VAPID JWT shape; 404/410 deletes, 429 backs off.
  - `sw`: notification URL allow-list unit test (the helper is a pure function in `public/js/lib/`, imported by `sw.js`); existing share-target tests untouched.
  - `cascade`: removing a device removes its membership and subscriptions; the last member out removes the sync group.
  - `sync groups`: pairing code (6 characters, 5 minutes) single-use, expiry, wrong-code limits, no enumeration; email join replaces settings only after the code is confirmed; forced merge never moves an address; a viewer or `{ r }` browser can't join or pair; members see only the masked hint; one device cannot be in two groups; the group's last visit is the latest member `last_seen`; one email per group however many devices.
  - `person`: the person-key rules of 3.5 (paired devices merge; an unpaired device with the same name is consumed by exactly one verified group; two verified groups with different emails stay separate; plain names behave as today); the name-taken warning appears only for a verified name.
  - `visit`: an upload before a visit is not mailed; an upload after it is, after 30 quiet minutes; the 4th alert carries the last-alert notice and the 5th is never sent without a visit.
- **`/security-review` checkpoint:** after PR 3 (the first outgoing mail: the code, the mail-bomb limits and the unsubscribe links) and again after PR 5 (push and the finished flow). Both are blocking for the next PR. Also run the checklist's section 2 for each deployed PR.

## 7. Staged delivery (small PRs)

Each PR is mergeable by itself, off by default, additive migration, a changelog line, and passes `npm run check`. After each, deploy to the dog test site first (the owner deploys), never to a family site until the end.

**PR 1 — Admin nudge, no sending (small).**
- Scope: `admin_waiting` summary (access, flagged-for-deletion, untrusted browsers) in `meInfo`; badge/dot shows the sum; tapping goes to the right tab; `alert_events` is **not** needed yet. Cron/`scheduled` dispatch refactor by `event.cron` (no behaviour change).
- Tests: `meInfo` counts, UI wiring, scheduled dispatch.
- Owner by hand: nothing. Dog site: file a fake access request and a flagged deletion, see the badge.
- Value: the admin gets an in-site nudge now; nothing to configure.

**PR 1b — Device sync (no email, no alerts yet).**
- Scope: Migration 0023; More → *My devices* (this browser, the other devices in its group with name and last seen, *Add another device* code, *I have a code*, *Leave*, optional leaderboard name); admin Devices tab *Treat as one person* / *Separate* and an "also named X" hint; leaderboard and `uploadedSince` use the person key (3.5, rules 1 and 4; the verified-email rules arrive with PR 3); cleanup of expired codes in the daily cron; help text, changelog.
- Tests: code single-use, expiry, wrong-code limits and no enumeration; viewers and `{ r }` refused; a device in only one group; the 8-device cap; forced group is visible to and leavable by the members; leaderboard sums three devices with three different names and still shows ungrouped devices as before (extend the existing leaderboard test data); cascade when a device is removed.
- Owner: nothing. Dog site: pair a phone and a laptop with a code, upload and edit from both under different names, see one leaderboard row; have the admin group a third; leave and rejoin.
- Value: the leaderboard stays honest for people with several devices, and it is the foundation for alerts. No migration depends on mail.

**PR 2 — Mail module and admin status (no user-facing alerts).**
- Scope: `src/mail.js` (adapters + validator + templating helpers), `ALERTS_KEY` helpers (encrypt/decrypt/HMAC), admin "Alerts" panel with global switch (default off), a plain **mail status** line (below) and *Send a test* buttons, `wrangler.example.jsonc` and `.dev.vars.example` names, README setup section, `docs/PRE-DEPLOY-CHECKLIST.md` additions (email section).
- Migration 0024 (prefs, follows, state, events, settings keys) lands here so later PRs only add code.
- **Plan-restricted detection (a safety net now that Workers Paid is confirmed):** the Cloudflare adapter maps Cloudflare's send errors to our own codes (`E_RECIPIENT_PLAN_RESTRICTED` → `needs_paid`, `E_SENDER_NOT_VERIFIED` → `domain_unverified`, `E_RECIPIENT_NOT_ALLOWED` → `binding_misconfigured`, `E_DAILY_LIMIT_EXCEEDED` / `E_RATE_LIMIT_EXCEEDED` → `limited`, `E_RECIPIENT_SUPPRESSED` → `suppressed`, others → `failed`), and the last result (code and time only, **never an address**) is kept in `settings.alerts_mail_status`. The Admin → Alerts panel shows it in plain words, e.g. **"Your Cloudflare account needs the Workers Paid plan to email people whose addresses aren't verified on this account. Messages to your own verified address still work. See *What to do by hand* in the README."** with the same wording whenever a real confirmation fails the same way (the person is told "Email isn't available on this site right now", never the cause). The same panel offers *Send a test to another address* (a handy check after any plan change). Detection is passive plus that test; a synthetic non-existent address is deliberately **not** used (it would cost a send and a hard bounce on a Paid account).
- Tests: adapters (fake provider), validator, crypto round-trip, admin-only access, error-code mapping to the status line and the exact wording, the status never containing an address.
- Owner: pick provider (Cloudflare: Workers Paid, onboard sending subdomain, add binding; or Resend), `wrangler secret put ALERTS_KEY`, set `MAIL_FROM`. Dog site: *Send a test to me*, check headers and inbox placement in four mailbox providers. **Decision gate: the deliverability result (inbox, not spam, in four mailbox providers) before PR 3; Resend only if it fails.**

**PR 3 — Sync groups, and add and confirm an email (user side), still no alerts.**
- Scope: Migration 0025 (address tables); **join by email code** added to the existing sync groups (PR 1b did pairing codes and admin grouping); the Alerts screen (the "not a newsletter" box and the email part only); endpoints to send a code, confirm it, delete the address and the four footer links; the **verified-email name rule and the name-taken warning** (3.5 rules 2 and 3); rate limits and throttle table; masked hint; cron prune of expired rows; help text. 
- Tests: all of 6.2's `confirm`, `privacy`, `cascade` items.
- **`/security-review` checkpoint 1.**
- Owner: nothing new. Dog site: join a third browser to an existing group by typing the same email and its code, add an address with Gmail and with Outlook, confirm, delete it, click each footer link in a real mail, ask for 4 codes quickly to see the limits, and type a name a verified person already uses.

**PR 4 — The sweep: new photos and admin alerts by email.**
- Scope: the single hourly cron per site (`17 * * * *`, replacing the daily entry; the daily jobs branch on the hour), the 30-minute upload quiet period, the "a visit cancels what you saw" rule, per-group debounce with cursors, the last-alert notice at 4, the message builder with the four footer links, switches `a_photos` and `a_admin` (ordinary admin news: flagged deletions, requests waiting over 7 days, new family browsers in auto trust mode), caps; admin debounce days setting; "Send me a test".
- Tests: `debounce`, `flood`, no-unconfirmed.
- Owner: change each site's cron line to `17 * * * *` (`wrangler.example.jsonc` is updated). Dog site: upload 40 photos → one mail at the first hourly run that is 30 minutes after the last upload; open the site before it → no mail; don't visit → nothing more for 7 days (set the debounce to 1 day on the dog site to test the timeout without waiting a week); after 4 mails without a visit the 4th says it is the last.

**PR 4b — Quick admin alerts (security events and access requests).**
- Scope: the `a_urgent` switch and `alert_urgent_state` (migration 0024 already carries them), `ctx` passed into `login()` and `elevate()`, events `newdev`, `elevate`, `badlogin` and `access` written in the same statements as their cause, `sendQuick` (claim, coalesce, daily cap with the admin-rights exception, circuit breaker) called with `ctx.waitUntil` for security events and the first access request, and by the hourly run for grouped events and retries, the coarse device description helper (allow-list, no IP or user agent stored), fixed templates and push text, admin copy.
- Tests: `urgent` (a new device login produces exactly one message within the claim; ten logins in a minute produce one message with a count; the daily cap stops the sixth message but never an elevation; the breaker; failure leaves the event unsent and the sweep retries it; no ordinary debounce state is touched; a non-admin sync group or a turned-off switch gets nothing; the message and the stored rows contain none of IP, user agent string, typed name or password; the wrong-password count threshold fires once), plus `messages` additions for the urgent templates.
- **`/security-review` checkpoint** (it touches the sign-in path): confirm `login()` and `elevate()` still behave identically for the person and that a failure in alert code can never fail or slow a sign-in (everything after the response-critical write is inside `waitUntil` and try/catch).
- Owner: nothing new. Dog site: sign in from a fresh browser (manual trust mode), elevate one, type a wrong password six times, file three access requests in a minute; see one message each (the access ones: the first at once, the other two together at the next hourly run), and the limits.

**PR 5 — Follows (groups) and requests.**
- Scope: `alert_follows`, follow picker (person, saved group, branch rules; reuse `public/js/lib/group.js` and the Family page's rule shapes), "which person are you?" picker (`me_person_id`), tag hook in `applyPhotoEdits`, ask/answer hooks, the switches `a_tags`, `a_me_tagged` and the four question/request opt-ins (4.1a), per-reason lines.
- Tests: `asks` (each of (a) to (d) reaches only its audience: a request on a photo I uploaded reaches me and not another member; a photo I'm no longer tagged on drops out; a viewer or blocked device never receives; no alert about my own action; withdrawn request disappears), `groups`, rule resolution equals the gallery's (a test that both call `peopleInRule` with the same rule and agree), face-naming/merge don't fire.
- Owner: nothing. Dog site: follow "X and descendants", tag a newly added grandchild, ask a question and answer it, ask for a better copy as a member.

**PR 6 — Web Push.**
- Scope: Migration 0026; `src/webpush.js`; `npm run vapid`; `sw.js` handlers; subscribe UI incl. iOS detection; push as a channel in the same sweep and same message; dead-subscription cleanup; help.
- Tests: `webpush`, `sw` helper, cleanup.
- **`/security-review` checkpoint 2.**
- Owner: `npm run vapid`, `wrangler secret put VAPID_PRIVATE_KEY`, set public key and subject vars. Dog site: Android Chrome (tab and installed), iPhone Home Screen app, revoke permission and see the row go on 410, deny the prompt.

**PR 7 — Polish and roll-out.**
- Scope: the first-run line (once, after 7 days, only if alerts are on), help pages, the "give up after 4 unvisited alerts" behaviour if not already in PR 4, admin counts, docs (README "Alerts" section, replace the "no email or push yet" note in the access-request paragraph), final privacy sweep.
- Owner: decide per site whether to switch alerts on; deploy to live sites one at a time after a week on the dog site; first family message (an email to the family is outside this repo).

**PR 8 — One person everywhere (stars, thumbs, questions, requests).**
- Scope: use the person key (3.5) for "mine" and the voter counts of stars and thumbs-down, "my questions and requests" and the answered notice; recount `photos.stars`, `downs`, `requests` when group membership or a verified claim changes; no change to stored history. (I have not read `src/collections.js`, `src/requests.js` and `src/questions.js` in detail; the first step of this PR is to confirm every place that uses the typed-name `who`.)
- Tests: three devices with three names count as one voter; an unpaired same-name device is consumed only by one verified group; counters recount on join and leave.
- Owner: nothing. Dog site: star the same photo from two paired devices; the count is 1.

## 8. Risks

- **Cloudflare Email Service is beta and new** (docs updated 2026-11-11 to 2026-12-07): behaviour, price or limits may change; deliverability for a new domain is unproven; no documented bounce webhook. Mitigation: the adapter switch to Resend.
- **iOS** Home Screen cookie storage is (I believe) separate from Safari: the installed app is a new device; push and sign-in both depend on this. Test on a real phone.
- **Cron:** one entry per site, hourly. Existing sites must edit their cron line. (Cron-trigger limit not verified; one entry per site avoids the question.)
- **D1/Workers limits:** sweep cost grows with devices × follows; batching and caps keep it bounded, but test with a synthetic 200-device, 500-person tree.
- **Debounce and "a visit cancels what you saw" use `last_seen`:** `loadDevice` refreshes `last_seen` at most every 10 minutes and the service worker's background fetches (if any appear later) must not count as a visit. Today the SW fetches nothing, so only real use counts.
- **One address per sync group**, not per device: phone, laptop and installed app share one address and one email. Two *different* people can't share one address.
- **Mail pre-fetchers** (Outlook safe-links, corporate scanners): the confirmation is a typed code, not a link, and the unsubscribe links only act on a button press (POST).
- **Scope creep:** comments, albums, digests and "someone replaced my photo" from the issue's idea list are **out** of this plan (the owner said "no marketing or digest extras"); the cursor model would allow them later.

## 9. Decisions and open questions

### Decided (owner, 2026-12-09)

- **D1. Cloudflare Email Service** is the default (Workers Paid confirmed). Resend only if the dog-site deliverability tests fail.
- **D2. Debounce:** 7 days by default (admin: 1 to 30), same for push.
- **D3. Messages** are short: rich text plus plain text and the site icon, the *reasons* with counts, no names (except the recipient's own), no photos. A link straight to the photo when there is exactly one.
- **D4. New browser or phone** = Device sync (pairing code, or email code, or admin grouping). An address belongs to one sync group, so a person's devices share it.
- **D5. Questions and requests** are their own opt-ins, all off: (a) answers to mine, (b) photos I'm in, (c) photos I uploaded, (d) **every** new one (open to any member, not only admins).
- **D6. Tag alerts** fire only for an accepted tag, never a suggestion, provisional edit, revert, merge or import.
- **D7. "Needs help"** means only a person's explicit ask on a field, or a better-copy request. A new photo with missing details is just a new photo. No upload-needs-details alert now; a possible future option for uploaders.
- **D8. Quick admin alerts** (opt-in, off by default): admin rights, wrong-password bursts, and (in manual trust mode) new browsers go **at once**; **the first access request goes at once**, others within 10 minutes are grouped into the next hourly email. A new browser in auto trust mode is ordinary news. Caps: 5 per group per day per class (admin rights never capped), a 10-minute window, a breaker at 20 events an hour. Details in 4.2a.
- **D9. Ignore uploads for 30 minutes.** A visit after an upload but before the email cancels that email (4.2).
- **D10. Footer has four links:** Change email notifications; Unsubscribe from all email (one click, keeps the address, which is still useful to join devices); Turn off this type (one link per reason line); Remove my details from the site (asks first, then deletes the address and settings).
- **D11. The Alerts screen starts with a "This isn't a newsletter" box** and says the email is stored encrypted, visible to no one using the site, and used to send these messages and to check it's you when adding a device. (It is encrypted, not only hashed: a hash can't be mailed to. Stated honestly in 5.)
- **D12. Codes:** 6 letters and digits, 5 minutes, once, for pairing and for email confirmation. No confirmation links.
- **D13. Sender names:** one subdomain per site, `mail.<site host>` (4 in 1.4). The dog site tests with Gmail and Outlook inboxes the owner controls.
- **D14. Cron:** one hourly entry per site; the daily jobs run inside it at 03:xx UTC.
- **D15. Stop after 4 unvisited alerts**; the 4th says it is the last and nothing more comes until a visit.
- **D16. Admin "other news"** (flagged deletions, requests waiting over 7 days, new family browsers in auto trust mode) is a debounced admin alert.
- **D17. "This is me":** one person only, offered once the email is confirmed.
- **D18. Same person, many devices:** paired devices count as one. A verified (confirmed-email) group also consumes unpaired devices with the same name; two verified groups with different emails stay separate; a warning shows when a name is taken by a verified person. Stars, thumbs and "mine" follow the same key in PR 8.
- **D19. Own Web Push code**, tested against the RFC vector.
- **D20. Starting points accepted:** code and confirmation limits, urgent caps, naming ("Device sync" in the UI, "sync group" in the docs), device-sync rules (always may Leave; forced merge drops both addresses; share only alert settings and the leaderboard name; 8 devices per group).
- **D21. Subdomain:** try `mail.<site host>` first on the dog site; if Cloudflare refuses it, use the sibling name. Decided by what works.
- **D22. First-run line:** once, after 7 days, only if alerts are on. Yes.
- **D23. Name matching:** same letters, ignoring capitals and spaces at the ends. Yes.
- **D24. Leaderboard name:** the most recently active member's, with an optional "show me as…". Yes.
- **D25. Message wording:** the draft is fine; the owner reviews it again when built.

### Still open

Nothing blocks any PR. Things to settle by testing:
1. **PR 2, dog site:** whether Cloudflare accepts `mail.<site host>` (D21), and whether Gmail and Outlook land the mail in the inbox with SPF, DKIM and DMARC passing.
2. **PR 1b onward:** none.
