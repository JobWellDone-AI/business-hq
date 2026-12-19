# Business profile

The setup interview fills this in (playbook Phase 1), and `setup/CUSTOMIZE.md` builds the CRM
from it. It isn't secret, but keep real customers' names, phone numbers and emails out of it.

**For the AI asking the questions:** ask one round at a time, in conversation, not as a form.
Use their words, give an example from their kind of business, and offer the default so "sounds
good" is a full answer. If they don't know, take the default: everything can change later in
Settings. After the last round, read the summary back and get a yes before customizing.
Each question shows its default in (brackets) and what the answer changes after →.

---

## Round 1: The business
1. What's the business called, and what does it sell, in one sentence?
   → `COMPANY_NAME`; shapes every example you give from here on
2. What should the CRM be called? (["<Business> HQ"]) → `APP_NAME`, page title
3. Owner's name, and the time zone the business runs on? → owner profile; follow-up timing and
   the daily automation run
4. Country and currency? ([US, USD]) → `CURRENCY`, `LOCALE`, phone formats, Supabase region

Answers:

## Round 2: Customers
5. Do you sell to businesses, to people/households, or both? → `USE_COMPANIES`
   (businesses or both = on; people only = off)
6. What do you call them: customers, clients, patients, members, students…? (["customers"])
   → wording pass, the "Customer" badge, the Customers pipeline name
7. If businesses: which industries do you mostly sell to? → `industry` list
8. Where are they: local area, a few states/regions, nationwide, international?
   → notes; international adds the privacy checks in Round 8

Answers:

## Round 3: What you sell and how you charge
9. Your main products or services (3–8 is plenty)? → `service` list
10. How do you charge: one-time, monthly/recurring, or both? Typical amounts and contract length?
   → which money fields matter, `DEFAULT_TERM_MONTHS` ([12]), examples in the QA walkthrough
11. Do you send quotes, estimates or proposals? What do you call them? (["proposals"])
   → wording pass for the Proposals tab and automation templates
12. What do you call one sale in progress: deal, job, project, order, case? (["deal"])
   → `NAV_LABELS.deals` and the wording pass

Answers:

## Round 4: Where leads come from
13. Where do new leads come from? (e.g. website form, referrals, Google, social media, ads, walk-ins,
   phone calls) → `lead_source` list
14. Does any tool collect leads today (website form, Typeform, Calendly, Facebook lead ads, Zapier)?
   → optional Phase 9 (leads arrive by themselves)
15. Roughly how many new leads a week? → Supabase plan advice, follow-up cadence size
16. Where do your current leads/customers live (spreadsheet, another CRM, paper)? Can you export a
   CSV? → optional Phase 11 (import). Don't ask for the file yet.

Answers:

## Round 5: Your sales steps
17. Walk me through what happens from first contact to "paid", in your words. (default stages:
   New lead → Contacted → Qualified → Proposal sent → Negotiating → Won, plus Nurture, Not a fit,
   Lost) → the Sales pipeline's stages
18. After a sale, what happens: delivery, a project, onboarding, an ongoing service, repeat
   orders? (default: Onboarding → In progress → Completed → Repeat customer, plus Churned)
   → the Customers pipeline's stages, or archive it if nothing happens after the sale
19. The top 3 reasons you lose a deal? → noted for reports; a separate lost stage only for a
   reason they want to count (each lost deal also has a free-text lost reason)
20. Anything you track on every deal that isn't covered yet (e.g. event date, vehicle, square
   footage, insurance carrier, renewal date)? → custom fields (type: text, number, date,
   dropdown, multi-select, yes/no, link) on the company, person or deal

Answers:

## Round 6: Follow-up
21. How do you reach leads: phone, email, text, in person, social DMs? → cadence step channels,
   call-outcome buttons. If they'd like to call or text from inside the CRM, note it under
   "Changes requested" as the phone add-on (`setup/PHONE.md`, after go-live): it needs a Twilio
   account and, for texting, carrier registration
22. After a call, what outcomes do you note? (default buttons: No Answer, Left VM, Talked – Follow Up,
   Talked – Not Ready, Wrong Number, Not Interested, Appointment Set) → call-outcome buttons
23. How long and how often do you chase a new lead before giving up? (default: the same day,
   weekly for 2 months, every 2 weeks to month 4, then monthly to a year) → the Standard
   follow-up cadence
24. What should happen with "not ready yet" leads? (default: Talked – Not Ready snoozes them
   for 90 days, then they're back in the follow-up list) → that outcome's snooze days; or turn on
   the "Not ready → Drip nurture" automation for a check-in every ~2 months

Answers:

## Round 7: Team, appointments and the look
25. Who will use it, and what do they do (owner, partner, sales rep, assistant, VA)? Any in other
   time zones? → team invites after go-live, admin vs team member roles
26. Do you book appointments? What kinds (phone, video, on-site, in your office)? Google Calendar?
   → appointment type labels, optional Phase 10
27. The 2–3 numbers you'd want to see every week? → dashboard notes; anything missing goes to
   "Changes requested"
28. Logo file and a brand color? (no logo = the app name in text; default accent mint green)
   → `LOGO_URL`, the theme colors

Answers:

## Round 8: Rules you work under (ask every business)
29. Do you call or text people who haven't contacted you first, or send bulk texts/emails?
   → note the consent and do-not-call rules in `AGENTS.md`; no texting gets built in setup
30. Will you store health, financial-account, children's or legal-case information?
   → keep it out, or flag that this setup isn't certified for it (HIPAA needs a BAA + paid plans)
31. Any customers in the EU/UK, Canada or California? → nearby Supabase region, the privacy note
32. Anyone (accountant, franchisor, insurer) who requires something specific about customer
   records? → note it; raise it before go-live

Answers:

---

## Summary (read back and confirmed)
- Confirmed by the owner on:

## Changes requested (after go-live)
Bigger features or reports they asked for. Build these after the CRM is live, one at a time.
