-- Background schedule for the automation engine. NOT a migration: run once with
--   npx supabase db query --remote --yes --file supabase/cron.sql
-- (or paste it into the Supabase SQL editor). Safe to re-run: a job with the
-- same name is replaced. If creating the extension fails, enable pg_cron under
-- Dashboard → Database → Extensions, then run this again.
--
-- Without it: wait steps never resume, and time-based triggers (time in stage,
-- deal stale, task overdue, no reply to proposal, date reached) and parked-deal
-- wake-ups never fire. Automations → Health shows "paused steps overdue" when
-- this is missing.
--
-- Times are UTC: 10:00 UTC = 5–6am Eastern, 2–3am Pacific, 10–11am London.
-- Move the daily run to just before the business's working day if it's elsewhere.

create extension if not exists pg_cron;

select cron.schedule('crm-due-jobs', '*/15 * * * *', $$select public.run_due_jobs()$$);
select cron.schedule('crm-daily-maintenance', '0 10 * * *', $$select public.run_daily_maintenance()$$);

-- check:   select jobname, schedule, active from cron.job;
-- history: select * from cron.job_run_details order by start_time desc limit 20;
-- remove:  select cron.unschedule('crm-due-jobs'); select cron.unschedule('crm-daily-maintenance');
