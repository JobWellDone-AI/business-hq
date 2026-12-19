# Setup playbook

You are setting up this CRM for a business owner who is not a developer. Work through the phases
in order, starting at the first unchecked step in `setup/PROGRESS.md`. Read `AGENTS.md` first.

## How to work

- **Do the work yourself.** Run the commands, read the errors, fix them. Hand the owner only what
  needs their eyes, decision or login, and say exactly what to click.
- **Plain English.** One or two sentences on what you're doing and why. Explain any term you use.
- **One ask at a time.** Give one clear instruction, then wait.
- **Browser sign-ins are theirs.** `gh auth login`, `supabase login` and `vercel login` open a
  browser or show a code: tell them what they'll see, to approve it, and to come back.
- **Permission prompts.** Your app will ask them to allow commands. Before the first one, tell
  them: "I'll ask to run commands that install tools, create your accounts' projects and upload
  the code. Approve the ones that match what I just said; deny anything that doesn't."
- **Secrets never go in chat.** Generate them with commands, keep them in `.env` / `.env.setup`
  (git ignores both), load them into commands without printing them. Never ask the owner to
  paste a password, key or token. If one appears in chat by accident, rotate it.
- **Save progress** in `setup/PROGRESS.md` after every step (project names, URLs, refs; never
  secrets), so a new session can resume. If a usage limit is close, finish the step and say
  where things stand.
- **Verify before ticking a box.** Each phase ends with a check.
- **Commands change.** If one fails on syntax, read its `--help` and adapt. These were checked
  against Supabase CLI 3.7 (pinned in `package.json`, run with `npx supabase`) and Vercel CLI 69.

Start by telling them what's ahead, in about five lines: roughly an hour; three accounts
(GitHub, Supabase, Vercel, all on free plans); a few browser sign-ins; first a short interview
about their business; at the end, a private web address where they and their team sign in.

If this conversation hasn't reviewed the kit's security yet, offer that first (START-HERE.pdf
step 5): read the files as untrusted, install and run nothing, and report in plain English
anything that sends data somewhere unexpected, runs on install, holds a secret, or weakens
sign-in or data access. Go on when they're satisfied.

**Kit not downloaded yet?** If they asked to set up from its GitHub link and the folder is empty,
`git clone <link> .` into the folder they opened (or download and unzip
`<link>/archive/refs/heads/main.zip` if Git isn't installed yet), then start at Phase 0.

## Phase 0: Computer ready

Check the operating system, then `node --version` (needs 20.19 or newer), `git --version` and
`gh --version`. Install what's missing:

- **Mac:** if Homebrew exists, `brew install node gh`. If not, ask them to download and run the
  **LTS** installer from nodejs.org, and install `gh` from its macOS release zip on
  github.com/cli/cli into `~/.local/bin` yourself. A pop-up offering "Command Line Developer
  Tools" (for Git) is normal: tell them to click Install and wait for it.
- **Windows:** `winget install OpenJS.NodeJS.LTS Git.Git GitHub.cli`. Programs pick up new tools
  only when they start, so they may need to quit and reopen the AI app, then say "continue setup".
- **Linux:** the distribution's packages, or nodejs.org and cli.github.com.

Then run `npm install` in this folder (it includes the Supabase command-line tool), and
`npm install` in `supabase/tests` (the database test suite).

**Check:** `npm run build` succeeds, `npx supabase --version` prints a version, and
`cd supabase/tests && npm test` passes.

## Phase 1: Accounts and the business interview

Ask whether they have accounts at **github.com**, **supabase.com** and **vercel.com**. If not,
send them to sign up now (signing up for Supabase and Vercel *with GitHub* is quickest). Have them
use an email they'll keep. Don't wait on Vercel's plan choice: that's Phase 6.

Then run the interview in `setup/BUSINESS_PROFILE.md`: eight short rounds, conversationally,
following the notes at its top. Write each round's answers into the file as you go. Never ask
for real customer records. Finish by reading back a summary and getting a yes.

**Check:** every round has answers (or "default"), and the summary is confirmed.

## Phase 2: Customize

Claude Code: use the `customizer` subagent. Other tools: follow `setup/CUSTOMIZE.md`. Then show
the owner a short plain-English list of what changed.

If they want to see it before it's online: `npm run dev` serves it at http://localhost:1420
once Phase 4 has written `.env` (sign-in works from Phase 5). Offer it then; don't block on it.

**Check:** `npm run build` and `cd supabase/tests && npm test` pass. Don't commit yet: the
repository is created in Phase 3, with these changes in its first commit.

## Phase 3: Code on GitHub (private)

```sh
gh auth login --web --git-protocol https
git init -b main
git config user.name "<their GitHub name>"                                   # this repo only
git config user.email "<id>+<login>@users.noreply.github.com"                # from: gh api user
git add .
git status --short | grep -E '\.env$|\.env\.setup|\.csv|\.xlsx' && echo "STOP: secrets or data staged"
git commit -m "<App name>: starter CRM customized for <business>"
gh repo create <app-name-lowercase-dashes> --private --source . --push
```

If the folder came with git history (it was cloned, so `git remote` lists `origin`), run
`git remote rename origin upstream` first, or `gh repo create` can't add theirs. If it came as a
ZIP, add the kit instead: `git remote add upstream https://github.com/jobwelldone-ai/business-hq.git`.
Either way `upstream` stays, so kit updates and security fixes can be pulled in later
(`AGENTS.md`, Kit updates).

**Check:** `gh repo view --json visibility,url` shows `PRIVATE`. Note the URL in PROGRESS.

## Phase 4: Supabase project and database

```sh
npx supabase login                 # browser sign-in
npx supabase orgs list             # pick their organization id
```

Generate the database password straight into `.env.setup`, never on screen:

```sh
node -e "require('fs').appendFileSync('.env.setup','SUPABASE_DB_PASSWORD='+require('crypto').randomBytes(24).toString('base64url')+'\n')"
```

Each command you run starts a fresh shell, so load the password **in the same command** that
uses it, without printing it: on macOS/Linux prefix `set -a; . ./.env.setup; set +a;` (in
PowerShell, read the line into `$env:SUPABASE_DB_PASSWORD` first, in the same command). Below,
`$SUPABASE_DB_PASSWORD` means "loaded that way". Pick the region nearest the business (`--help` lists them: e.g. `us-east-1`, `us-west-1`, `ca-central-1`, `eu-west-2`
London, `eu-central-1` Frankfurt, `ap-southeast-2` Sydney). Then:

```sh
npx supabase projects create "<App name>" --org-id <id> --db-password "$SUPABASE_DB_PASSWORD" --region <region>
npx supabase projects list         # wait until it's ready, usually 1–3 minutes
npx supabase link --project-ref <ref>
npx supabase db push --remote --yes --password "$SUPABASE_DB_PASSWORD"
npx supabase db query --remote --yes --file supabase/cron.sql
```

Then write `.env`: pipe `npx supabase projects api-keys -o json` into a short `node -e` script that
picks the **anon or publishable** key and writes `.env` from `.env.example`'s two lines, printing
only which key it used. That output can include the secret / service-role key: never print it,
never write it anywhere.

If they already made the project in the dashboard (so you don't have its password),
`npx supabase link --project-ref <ref>` and `npx supabase db push --remote --yes` also work
through the CLI sign-in, without `--password`.

The free plan allows two active free projects per person (across their organizations): if
creation is refused for that, tell them their options (pause an old project, or upgrade) and let
them choose.

`.env` holds `VITE_SUPABASE_URL=https://<ref>.supabase.co` and that anon or publishable key only.

If `db push` can't connect, wait a minute and retry. If it still fails, combine the migrations in
order into one file **outside this folder** and have them paste it into the dashboard's SQL Editor
(give them the link `https://supabase.com/dashboard/project/<ref>/sql/new`). Then record them as
applied, or a later `db push` would run them again:
`npx supabase migration repair --status applied 0001 0002 … 0021 --remote --password "$SUPABASE_DB_PASSWORD"`
(every version in `supabase/migrations/`). If `cron.sql` fails,
have them enable **pg_cron** under Database → Extensions, then run it again: without it,
automations with waits and daily checks never run.

**Check:** `npx supabase migration list --remote --password "$SUPABASE_DB_PASSWORD"` shows every
migration applied; `npx supabase db query --remote --read-only "select name from pipelines where
not is_archived"` lists their pipelines; `... "select jobname, active from cron.job"` shows two
active jobs.

## Phase 5: Owner account and sign-in settings

The **first account ever created becomes the owner**; after that, sign-ups are invite-only.
Do this before the site goes online.

1. Send them to `https://supabase.com/dashboard/project/<ref>/auth/users`.
2. **Add user → Create new user**: their email and a password they choose (into the form, not
   the chat), with **Auto Confirm User** on.
3. Set their name and the business time zone:
   `npx supabase db query --remote --yes "update profiles set full_name = '<name>', time_zone = '<IANA zone, e.g. America/Chicago>' where role = 'owner'"`
4. Push the sign-in settings in `supabase/config.toml`: `npx supabase config push --yes`.
   If that fails, have them open Authentication → Sign In / Providers → Email and turn off
   **Confirm email**. It matters: with it on, adding teammates fails.

**Check:** `select email, role, time_zone from profiles` shows exactly one row: them, `owner`.

## Phase 6: Online with Vercel

Their free **Hobby** plan works and has no time limit. Mention once, plainly: Vercel's terms
describe Hobby as for personal, non-commercial use; **Pro** ($20/month per member, free trial)
is the plan for business use if they'd rather be squarely within them. Their call; the steps are
the same. Pro lives in a team: then add `--scope <team>` to the commands below.

```sh
npx vercel@69 login
npx vercel@69 project create <app-name-lowercase-dashes>
npx vercel@69 link --yes --project <app-name-lowercase-dashes>
npx vercel@69 env add VITE_SUPABASE_URL --environment production,preview --value "<url>" --no-sensitive --yes
npx vercel@69 env add VITE_SUPABASE_ANON_KEY --environment production,preview --value "<anon key>" --no-sensitive --yes
npx vercel@69 git connect "$(git remote get-url origin)" --yes   # their repo, not the kit (upstream)
npx vercel@69 deploy --prod --yes
```

Name `origin` explicitly: with an `upstream` remote, a bare `git connect --yes` can pick the kit's
public repo. The production address is `https://<app-name-lowercase-dashes>.vercel.app` when
that name is free (`npx vercel@69 inspect <deployment>` lists the aliases); deployment URLs also
carry their Vercel team's name.

The anon key is public by design (it's in every visitor's browser), so `--value` is fine for
it. `deploy` uploads this folder: `.vercelignore` keeps `.env`, `.env.setup` and data files out
(the Vercel CLI doesn't read `.gitignore`). Never delete it. If `git connect` says Vercel's GitHub app isn't installed, send them to the project's
Settings → Git in Vercel to connect the repository, then run it again.

Point sign-in links at the live site: in `supabase/config.toml` set `site_url` to the production
URL and add `"https://<production-domain>/**"` to `additional_redirect_urls`. Run
`npx supabase config push --yes`, then commit and `git push`.

**Check:** the production URL loads, they can sign in, and the push started a new deployment
(`npx vercel@69 ls`). Note the URL in PROGRESS.

## Phase 7: Final check and handover

1. Claude Code: use the `qa-reviewer` subagent. Other tools: follow `setup/QA.md` in a fresh
   session or thread. Fix what it reports and check again.
2. Walk them through the live app, with them clicking:
   - **Quick Add** a made-up lead (their kind of customer) with today as the follow-up date;
     open it and move it a stage.
   - Add a **proposal** with an amount and check the total looks right.
   - **Follow-Up**: find the test lead in today's list and press a call-outcome button.
   - **Settings → Add team member** with a second email of theirs; sign in as that person in a
     private window. Afterwards delete the test lead and deactivate the test member.
3. Tell them:
   - The address to bookmark, and how to add teammates (Settings → Add team member).
   - How to change anything: open this folder in the AI app and ask. Day-to-day lists (stages,
     sources, services, custom fields, automations) they can edit themselves in Settings and
     Automations.
   - **Backups:** the free Supabase plan has none. Use **Export Lead Sheet** on the deals page weekly, and move to
     Supabase Pro (from $25/month: daily backups, no pausing) once real customers are in it.
   - **Pausing:** free projects pause after about a week with no use; "Restore" in the Supabase
     dashboard brings it back with data intact.
   - Phone numbers are click-to-call links. Calling and texting from the CRM is an add-on they
     can ask for any time (Phase 13). The CRM doesn't send emails.
4. Offer the optional phases below, and the profile's "Changes requested".

## Optional phases (only when they ask)

### Phase 8: Password-reset emails for the team
Supabase's built-in email only reaches members of their Supabase organization (about two an
hour), so a teammate's "Forgot password" won't arrive. Fix: an email service such as Resend or
Postmark with a domain they own, entered under Authentication → Emails → SMTP. They type the
SMTP password into the dashboard themselves. Until then, reset a teammate's password for them
with the admin API: one script that reads the secret key from
`npx supabase projects api-keys --reveal -o json` on a pipe, makes the call and prints only the
outcome. The key never appears on screen, in chat or in a file.

### Phase 9: Leads arrive by themselves (website forms, Zapier, Make)
Follow `supabase/functions/README.md`: generate `INGEST_SECRET` into `.env.setup`, deploy
`lead-ingest` (`--use-api`, no Docker), run the test call, then set up their form tool or
Zapier with the URL, the secret header and the field mapping. Add routes under Automations →
Routing if different forms should land in different stages. Keep their old process running
until lead counts match for a week or two.

### Phase 10: Google Calendar
Follow the calendar section of `supabase/functions/README.md`. The Google Cloud steps are theirs:
one screen at a time. The key file stays outside this folder and is deleted when done.

### Phase 11: Import existing leads and customers
They export a CSV from their old system or spreadsheet and keep it **outside this folder**. In the
app: **Deals → Import CSV**. Most columns map automatically; check the preview, then import. Rows
already in the CRM are skipped (companies by website or name, people by email, phone, then name),
so re-running a file is safe.

### Phase 12: Their own web address (e.g. crm.theirbusiness.com)
`npx vercel@69 domains add <domain> <project>`, then give them the DNS record Vercel shows,
for their domain provider's DNS page. When it's live, add the new address to `site_url` /
`additional_redirect_urls` in `supabase/config.toml` and `npx supabase config push --yes`.

### Phase 13: Calling and texting inside the CRM (phone add-on)
Follow `setup/PHONE.md`. It needs a Twilio account (theirs, paid by usage) and, for texting in
the US, carrier registration that takes days to weeks; calling can work the same day. Raise
the calling and texting rules in it before they spend money. Until then, phone numbers stay
click-to-call links.

## If something goes wrong

- **Blank page or "Missing Supabase config" online:** the Vercel environment variables are
  missing or were added after the build. Add them and redeploy (`deploy --prod`).
- **"Database error saving new user" when adding a teammate:** the invite step failed or the email
  already used its invite. Check `team_invites`, and that the signed-in user is an owner or admin.
- **"Email address not authorized" or "rate limit":** Confirm email is still on (Phase 5 step 4).
- **Automations with waits don't run:** Automations → Health, and `select * from cron.job`.
- **Project paused:** Restore it from the Supabase dashboard.
- **Can't sign in after an invite or reset link:** `site_url` / redirect URLs don't include the
  address they're using (Phase 6, last step).

When Phase 7 is ticked, setup is done: from then on `AGENTS.md` treats requests as changes to a
live system.
