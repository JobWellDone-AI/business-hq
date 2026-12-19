# Edge Functions

Optional server functions. None is needed for the CRM to work; setup
offers them once the CRM is live (`setup/PLAYBOOK.md`, optional phases).

The three `twilio-*` functions are the phone add-on (calling and texting from the
browser). They're off by default and set up only through `setup/PHONE.md`.

Every command below runs from the repo root and needs `npx supabase login` and
`npx supabase link` done first (setup Phase 4 does both).

## `lead-ingest` — leads from forms, Zapier, Make and other tools

The front door for leads that arrive by webhook. The function checks a shared
secret and passes the body to the SQL function `ingest_lead()`
(`migrations/0019_business_model.sql`), which matches or creates the person, the
company and the deal, logs the lead's message, attaches tags, applies lead routes
and fires "inbound lead" automation rules. Every call, good or bad, is logged in
`inbound_events` (Automations → Routing shows them).

**Never put the secret in website code.** A form on a public web page can't keep
a secret. Send website leads through a form tool's webhook (Jotform, Typeform,
Tally, Gravity Forms, Webflow, Squarespace via Zapier…) or through Zapier / Make,
which keep the secret on their servers.

### Deploy

```sh
# the secret goes straight into .env.setup (git-ignored), never onto the screen
grep -q '^INGEST_SECRET=' .env.setup 2>/dev/null || printf 'INGEST_SECRET=%s\n' "$(openssl rand -hex 32)" >> .env.setup
set -a; . ./.env.setup; set +a; npx supabase secrets set INGEST_SECRET="$INGEST_SECRET"
npx supabase functions deploy lead-ingest --no-verify-jwt --use-api --yes   # --use-api: no Docker needed
```

`--no-verify-jwt` is needed because the caller is another tool, not a signed-in
user; the secret header is what protects it.

### Test

```sh
curl -sS -X POST "https://<project-ref>.supabase.co/functions/v1/lead-ingest" \
  -H "content-type: application/json" -H "x-ingest-secret: $INGEST_SECRET" \
  -d '{"source":"Website","full_name":"Test Lead","email":"test@example.com","phone":"555-201-0000","message":"Testing the webhook","tags":"test"}'
```

Expect `"created_deal": true`. Run it again and expect `"duplicate": true`. Then
delete the test deal in the app.

### Settings to give the form tool / Zapier / Make

| Setting | Value |
|---|---|
| URL | `https://<project-ref>.supabase.co/functions/v1/lead-ingest` |
| Method | POST |
| Header | `x-ingest-secret`: the secret (the owner copies it from the `INGEST_SECRET=` line of `.env.setup`, opened in a text editor, straight into the tool) |
| Body | JSON (or form fields) with the keys below |

| Key | What it is |
|---|---|
| `source` | Lead source, matched to Settings → Lookups → Lead sources (default `Website`) |
| `full_name` or `name`, or `first_name` + `last_name` | The person |
| `email`, `phone`, `phone2`, `phones` (list) | How to reach them |
| `company`, `website`, `job_title` | Their business (optional) |
| `address`, `city`, `state`, `zip` | On the company if there is one, else on the person |
| `service` | A service name from Lookups |
| `amount`, `monthly_amount` | Money they mentioned (`$1,200` is fine) |
| `message` or `notes` | What they wrote; logged on the deal once |
| `campaign` | Which ad, list or campaign it came from |
| `tags` | One string (`"a, b"`) or a list; lead routes use them |
| `custom_fields` | Object of custom deal fields by key (Settings → Custom fields); other keys are ignored |

A lead needs at least a name, phone, email or company.

### What happens to a lead

1. Same exact payload again → returns the first result (`duplicate: true`).
2. The person is matched by phone (any format), then email; the company by
   website domain, then exact name. New ones are created.
3. A repeat lead reuses the person's (else the company's) newest open deal and
   only fills blanks. Otherwise a new deal starts where the lead routes say
   (Automations → Routing), or in the default pipeline's first stage.
4. The message is logged as a note; tags are attached (each fires "tag added"
   rules); "inbound lead" rules run.

## `calendar-sync` — appointments → Google Calendar

Copies Calendar-page appointments (`migrations/0014_appointments.sql`) to each person's Google
Calendar and reads their Google free/busy so VAs can see when someone is already booked. One-way:
the CRM is the source of truth; editing the event in Google doesn't change the appointment.

Google access is a **service account** (a robot Google user). Each person shares their calendar with it,
so there's no OAuth consent screen, no app verification, and no token that expires.

### One-time setup

1. Apply migration `0014_appointments.sql` in the Supabase SQL editor.
2. Google Cloud (free): <https://console.cloud.google.com>, signed in as the owner's Google account
   - create a project (e.g. `my-crm`)
   - **APIs & Services → Library → Google Calendar API → Enable**
   - **IAM & Admin → Service Accounts → Create service account** (name `crm-calendar`, no roles needed)
   - open it → **Keys → Add key → Create new key → JSON**: a `.json` file downloads. Treat it like a password.
3. Set the secrets and deploy (keep JWT verification **on** — the app calls it with the signed-in user):
   ```sh
   npx supabase secrets set GOOGLE_SERVICE_ACCOUNT_JSON="$(cat ~/Downloads/<the-key>.json)"
   npx supabase secrets set APP_URL=https://<the-vercel-app-domain>   # optional: deal links in events
   npx supabase functions deploy calendar-sync --use-api --yes
   ```
   Then delete the downloaded key file.
4. In Google Calendar → **Settings → (your calendar) → Share with specific people → Add people**:
   the service account's email (`crm-calendar@<project>.iam.gserviceaccount.com`, also shown in
   the CRM → Settings → Google Calendar) with **Make changes to events**.
5. In the CRM → **Settings → Google Calendar & time zones**: enter your Gmail address as your
   Google Calendar and Save. Your upcoming appointments are copied over immediately.

### How it behaves

- Saving an appointment marks it `pending` (DB trigger); the app then calls the function, which
  creates or updates the event and marks it `synced` (or `error` with Google's message).
- The Google event id is the appointment's id, so retries never create duplicates.
- Delete or cancel → event removed. Reassign to someone else → moved to their calendar.
- Assigned to someone with no Google Calendar set → `skipped` (it's still on the CRM's calendar).
- Anything left `pending` (tab closed mid-save) is pushed the next time anyone opens the Calendar
  page; the page also has a **Sync now** button.

### Smoke test

Book a 15-minute appointment on the Calendar page for yourself → it should show up in Google
Calendar within a few seconds, and the appointment's dialog should say "✓ On …'s Google Calendar".
If it says "sync failed … is <calendar> shared with the service account", redo step 4.
