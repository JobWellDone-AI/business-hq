# Phone add-on: calling and texting inside the CRM (Twilio)

Off by default. Until it's on, every phone number in the CRM is a click-to-call link that
opens the phone app on the computer or phone you're using, and nothing below is used.

Turn it on only when the owner asks ("turn on calling and texting"). Setup is mostly waiting on
the phone provider: calling can work the same day; **texting needs carrier registration**,
which usually takes days to a few weeks.

## What turning it on adds

- A **📞 Call** button next to every number: calls go out from the browser (headset or laptop
  mic), from the business number, and log themselves on the deal with talk time.
- **Texting** on each deal and on the Follow-Up card, with saved templates
  (`{first_name}`, `{company}`, `{service}`, `{my_name}`).
- An **Inbox** page with every call and text; live alerts for new texts and missed calls.
- **Team numbers** (Settings → Team) and **clock in/out**: a call back to a teammate's number
  rings their browser while they're clocked in, otherwise the owner's cell.
- Guards that are always on: numbers marked Do Not Call are refused; a reply of STOP marks the
  number Do Not Call; a warning before calling or texting outside 8am–9pm where the lead is;
  only US and Canada numbers by default, without the Caribbean and premium (900) +1 area codes
  (`phone_number_allowed()` in `supabase/migrations/0020_phone_addon.sql`); at most 120 texts
  an hour per person. Calls aren't recorded.

The code (database tables, the `twilio-token`, `twilio-voice` and `twilio-sms` functions, the
screens) ships with the kit; the tables already exist and sit unused. Turning it on is
accounts and settings, plus one switch: `IN_APP_PHONE` in `src/lib/brand.ts`.

## Before anything: the rules (owner's call, not yours)

Say this to the owner in plain words and let them decide. Don't give legal advice.

- Calling or texting people about their own inquiry is normal; **cold** calling or texting,
  autodialers and bulk texts have consent and do-not-call rules (in the US: the TCPA, the
  national Do Not Call list, state rules). The CRM dials one number at a time, on a click.
- **Texting from a business number in the US requires carrier registration** (A2P 10DLC):
  unregistered texts get blocked. Other countries have their own rules.
- Recording calls needs consent in many places; this add-on doesn't record.

## Step 1 (owner): Twilio account and a number

Another provider (Telnyx, Plivo, Vonage…) can work, but only Twilio is built in; anything else
means rewriting the three functions. Recommend Twilio unless they already use something else.

1. Sign up at twilio.com, verify the email and phone, then **upgrade** (add a card): a trial can
   only call and text numbers it has verified, and adds a trial notice to every text.
2. **Phone Numbers → Buy a number**: a local number with Voice and SMS (about $1.15/month in
   the US). Calls cost about 1–2¢ a minute, texts about 1¢ each plus carrier fees.
3. **Lock down where it can reach:** Voice → Settings → **Geo permissions** and Messaging →
   Settings → **Geo permissions**: only the countries they call (US and Canada), nothing marked
   high-risk. Then a **usage alert** (Billing / Usage triggers) that emails them if a day's spend
   passes an amount they pick, e.g. $25. These, with the CRM's own guards, cap surprise charges.
4. Open `.env.setup` in a text editor (you create the lines, they paste the values; never in
   the chat) and fill in from the Twilio console home page:
   ```
   TWILIO_ACCOUNT_SID=
   TWILIO_AUTH_TOKEN=
   TWILIO_CALLER_ID=        # the number they bought, as +15551234567
   TWILIO_FORWARD_TO=       # the owner's cell: missed browser calls ring here
   ```

## Step 2 (you): connect it

Load `.env.setup` in the same command as each step (`set -a; . ./.env.setup; set +a; …`). Never
print a value. Twilio's API uses `-u "$TWILIO_ACCOUNT_SID:$TWILIO_AUTH_TOKEN"`.

1. **Check the account:** `GET https://api.twilio.com/2010-04-01/Accounts/$TWILIO_ACCOUNT_SID.json`
   piped into a script that prints only `status` (`active`) and `type` (`Full`, not `Trial`): the
   response also contains the auth token.
2. **API key** (Standard): `POST …/Accounts/$SID/Keys.json` with `FriendlyName=CRM`. Write the
   returned `sid` and `secret` to `.env.setup` as `TWILIO_API_KEY_SID` / `TWILIO_API_KEY_SECRET`
   straight from the response (e.g. pipe into a small node script); the secret is shown once.
3. **Function URLs:** `https://<project-ref>.supabase.co/functions/v1/twilio-voice` and `…/twilio-sms`.
4. **TwiML App** (browser calls): `POST …/Accounts/$SID/Applications.json` with
   `FriendlyName=CRM`, `VoiceUrl=<twilio-voice URL>`, `VoiceMethod=POST`. Save the `AP…` sid as
   `TWILIO_TWIML_APP_SID`.
5. **The number:** find its `PN…` sid (`GET …/IncomingPhoneNumbers.json?PhoneNumber=<E.164>`), then
   `POST …/IncomingPhoneNumbers/<PN>.json` with `VoiceUrl=<twilio-voice URL>`, `VoiceMethod=POST`.
6. **Messaging Service** (texting): `POST https://messaging.twilio.com/v1/Services` with
   `FriendlyName=CRM`, `InboundRequestUrl=<twilio-sms URL>?step=inbound`, `InboundMethod=POST`;
   then `POST https://messaging.twilio.com/v1/Services/<MG>/PhoneNumbers` with
   `PhoneNumberSid=<PN>`. Save the `MG…` sid as `TWILIO_MESSAGING_SERVICE_SID`.
7. **Secrets and functions** (`--no-verify-jwt`: Twilio has no Supabase session; every request is
   checked against Twilio's signature, and app requests against the user's sign-in):
   ```sh
   npx supabase secrets set TWILIO_ACCOUNT_SID="$TWILIO_ACCOUNT_SID" TWILIO_AUTH_TOKEN="$TWILIO_AUTH_TOKEN" \
     TWILIO_API_KEY_SID="$TWILIO_API_KEY_SID" TWILIO_API_KEY_SECRET="$TWILIO_API_KEY_SECRET" \
     TWILIO_TWIML_APP_SID="$TWILIO_TWIML_APP_SID" TWILIO_CALLER_ID="$TWILIO_CALLER_ID" \
     TWILIO_FORWARD_TO="$TWILIO_FORWARD_TO" TWILIO_MESSAGING_SERVICE_SID="$TWILIO_MESSAGING_SERVICE_SID"
   for f in twilio-token twilio-voice twilio-sms; do
     npx supabase functions deploy $f --no-verify-jwt --use-api --yes
   done
   ```
8. **Switch it on:** on a branch, set `IN_APP_PHONE = true` in `src/lib/brand.ts`, run
   `npm run build`, open a pull request, let the owner click through the preview, merge when
   they say so (see `AGENTS.md`, Shipping).
9. **Numbers to people:** the owner opens Settings → Team and enters the number next to their
   own name (and a teammate's, if each person has their own number; every number must be
   added to the Messaging Service, step 6).

**Other countries:** change `phone_number_allowed()` in a new migration (the comment shows how),
and check that country's own texting rules (Step 3 below is for the US).

## Step 3 (owner): carrier registration, for texting

Twilio console → **Messaging → Regulatory Compliance → A2P 10DLC**. They need their legal
business name, address, EIN (or register as a sole proprietor if they have none), website, and
a description of who they text and how those people agreed to it. When asked for a Messaging
Service, pick the "CRM" one from step 6. Fees are small (a few dollars one-time for the brand,
plus a campaign fee: one-time vetting and about $2–$10 a month); approval usually takes days
to a few weeks. Until it's approved, texts may be blocked; calling works meanwhile.

## Check

1. Owner clicks **📞 Call** on a test contact that has their own cell: it rings, the call shows
   on the deal's timeline with talk time.
2. They call the business number from another phone while not clocked in: their cell rings
   (`TWILIO_FORWARD_TO`). Unanswered → a "Missed call" alert.
3. After registration is approved: send a text to their own cell, reply to it; the reply shows
   in the Inbox and the bell. Reply STOP from a test phone: that number becomes Do Not Call.

If something fails: Twilio console → **Monitor → Logs** (calls, messages, errors), and
`npx supabase functions logs <name>`. The function returns a plain message when a secret is
missing.

Tick "Phone add-on" in `setup/PROGRESS.md` and note the number(s) (not the keys).

## Turning it off again

Set `IN_APP_PHONE = false` and ship it, then release the number in Twilio (or keep paying for
it). The data stays.
