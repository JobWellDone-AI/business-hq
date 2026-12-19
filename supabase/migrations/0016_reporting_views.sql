-- ============================================================
-- 0016_reporting_views.sql
-- ============================================================
-- What: a `reporting` schema of named, read-only views for Claude (Supabase
-- MCP) and any later report: deal_overview, proposal_log, pipeline_snapshot,
-- weekly_kpis, team_activity_weekly, cracks. Plus a NOLOGIN role
-- `reporting_reader` that can read these views and nothing else.
-- Why: Claude reading raw tables re-invents "proposals sent" every time it is
-- asked. Each KPI gets one definition here, matching the dashboard functions
-- (kpi_stage_weekly, kpi_activity, deals_missing_next_step). Weeks start
-- Monday, UTC, like those functions.
-- Security: the views run as their owner (not security_invoker) so that
-- reporting_reader needs no rights on the base tables. For the same reason they
-- don't read the public security_invoker views (deal_stage_times,
-- deal_touch_stats, deals_missing_next_step); that logic is repeated inline. That is safe only
-- because `reporting` is NOT an API-exposed schema: anon / authenticated get
-- no access (revoked below). Do not add `reporting` to the API's exposed
-- schemas. The views include contact names and phone numbers.
-- Rollback:
--   drop schema if exists reporting cascade;
--   drop role if exists reporting_reader;
-- ============================================================
begin;

create schema if not exists reporting;
revoke all on schema reporting from public, anon, authenticated;

comment on schema reporting is
  'CRM reporting views. START HERE for any question about leads, proposals, '
  'pipelines or KPIs, instead of querying public tables. One row per live deal: '
  'deal_overview. Every proposal: proposal_log. Current counts by stage: pipeline_snapshot. '
  'Weekly numbers: weekly_kpis (team) and team_activity_weekly (per user). '
  'Things that slipped: cracks. Weeks start Monday, UTC. Soft-deleted deals are excluded.';

-- ============================================================
-- 1. deal_overview: one row per live deal
-- ============================================================
create or replace view reporting.deal_overview as
select d.id as deal_id,
       s.full_name as contact_name,
       s.primary_phone as contact_phone,
       src.label as lead_source,
       p.name as pipeline,
       ps.label as stage,
       ps.sort_order as stage_order,
       case when ps.is_won then 'won' when ps.is_lost then 'lost' else 'open' end as outcome,
       coalesce(ps.is_contract, false) as is_contract_stage,
       d.is_parked,
       d.parked_until,
       d.state,
       d.county,
       d.apn,
       d.acreage,
       d.property_address,
       d.campaign,
       d.asking_price,
       d.proposal_price,
       lo.proposal_amount as latest_proposal_amount,
       lo.proposal_date as latest_proposal_date,
       lo.proposal_status as latest_proposal_status,
       coalesce(oc.proposal_count, 0) as proposal_count,
       st.entered_stage_at,
       st.days_in_stage,
       d.last_contact_date,
       (current_date - d.last_contact_date) as days_since_contact,
       ts.attempts,
       ts.last_touch_at,
       coalesce(tk.open_tasks, 0) as open_tasks,
       coalesce(tk.overdue_tasks, 0) as overdue_tasks,
       tk.next_task_due,
       tg.tags,
       d.expected_close_date,
       d.actual_close_date,
       d.created_at
from deals d
left join contacts s on s.id = d.primary_contact_id
left join lookup_values src on src.id = s.lead_source_id
left join pipelines p on p.id = d.pipeline_id
left join pipeline_stages ps on ps.id = d.stage_id
left join lateral (   -- same as public.deal_stage_times
  select h.changed_at as entered_stage_at, (current_date - h.changed_at::date) as days_in_stage
  from deal_stage_history h
  where h.deal_id = d.id and h.to_stage_id is not distinct from d.stage_id
  order by h.changed_at desc limit 1
) st on true
left join lateral (   -- same as public.deal_touch_stats
  select count(a.id) filter (where coalesce(disp.counts_as_attempt,
                                            a.channel in ('call', 'sms', 'email', 'voicemail'))) as attempts,
         max(a.activity_date) filter (where a.channel in ('call', 'sms', 'email', 'voicemail')) as last_touch_at
  from activities a left join dispositions disp on disp.id = a.disposition_id
  where a.deal_id = d.id
) ts on true
left join lateral (
  select o.proposal_amount, o.proposal_date, o.proposal_status from proposals o
  where o.deal_id = d.id order by o.proposal_date desc, o.created_at desc limit 1
) lo on true
left join lateral (select count(*) as proposal_count from proposals o where o.deal_id = d.id) oc on true
left join lateral (
  select count(*) as open_tasks,
         count(*) filter (where t.due_date < current_date) as overdue_tasks,
         min(t.due_date) as next_task_due
  from tasks t where t.deal_id = d.id and not t.completed and t.deleted_at is null
) tk on true
left join lateral (
  select array_agg(t.label order by t.label) as tags
  from deal_tags dt join tags t on t.id = dt.tag_id where dt.deal_id = d.id
) tg on true
where d.deleted_at is null;

comment on view reporting.deal_overview is
  'One row per live (not deleted) deal with contact, pipeline/stage, property, money, '
  'latest proposal, time in stage, touches and open tasks. outcome = open | won | lost '
  '(from the stage). proposal_price is the number typed on the deal; latest_proposal_amount '
  'is the most recent row in the proposals log.';

-- ============================================================
-- 2. proposal_log: every proposal, with follow-up after it
-- ============================================================
create or replace view reporting.proposal_log as
select o.id as proposal_id,
       o.deal_id,
       s.full_name as contact_name,
       p.name as pipeline,
       ps.label as current_stage,
       d.state,
       d.county,
       d.acreage,
       d.asking_price,
       o.proposal_amount,
       case when d.asking_price > 0 then round(100.0 * o.proposal_amount / d.asking_price, 1) end as proposal_pct_of_ask,
       o.proposal_date,
       o.proposal_status,
       o.counter_amount,
       pr.full_name as sent_by,
       (current_date - o.proposal_date) as days_since_proposal,
       (o.id = (select o2.id from proposals o2 where o2.deal_id = o.deal_id
                order by o2.proposal_date desc, o2.created_at desc limit 1)) as is_latest,
       fu.touches_after_proposal,
       fu.last_touch_after_proposal,
       o.notes
from proposals o
join deals d on d.id = o.deal_id and d.deleted_at is null
left join contacts s on s.id = d.primary_contact_id
left join pipelines p on p.id = d.pipeline_id
left join pipeline_stages ps on ps.id = d.stage_id
left join profiles pr on pr.id = o.created_by
left join lateral (
  select count(*) as touches_after_proposal, max(a.activity_date) as last_touch_after_proposal
  from activities a
  where a.deal_id = o.deal_id
    and a.channel in ('call', 'sms', 'email', 'voicemail')
    and a.activity_date::date > o.proposal_date
) fu on true;

comment on view reporting.proposal_log is
  'Every proposal row (the proposals table is the system of record for proposals sent). '
  'proposal_status = sent | declined | countered | accepted. touches_after_proposal counts '
  'calls/texts/emails/voicemails logged on the deal after the proposal date. '
  'is_latest = the most recent proposal on that deal.';

-- ============================================================
-- 3. pipeline_snapshot: right now, by pipeline and stage
-- ============================================================
create or replace view reporting.pipeline_snapshot as
select p.name as pipeline,
       p.sort_order as pipeline_order,
       ps.label as stage,
       ps.sort_order as stage_order,
       case when ps.is_won then 'won' when ps.is_lost then 'lost' else 'open' end as outcome,
       count(d.id) as deals,
       count(d.id) filter (where d.is_parked) as parked,
       count(d.id) filter (where d.created_at > now() - interval '7 days') as new_last_7_days,
       sum(d.asking_price) as total_asking,
       sum(d.proposal_price) as total_proposal_price,
       sum(d.acreage) as total_acres,
       round(avg(st.days_in_stage), 1) as avg_days_in_stage
from pipelines p
join pipeline_stages ps on ps.pipeline_id = p.id and not ps.is_archived
left join deals d on d.stage_id = ps.id and d.deleted_at is null
left join lateral (   -- same as public.deal_stage_times
  select h.changed_at as entered_stage_at, (current_date - h.changed_at::date) as days_in_stage
  from deal_stage_history h
  where h.deal_id = d.id and h.to_stage_id is not distinct from d.stage_id
  order by h.changed_at desc limit 1
) st on true
where not p.is_archived
group by p.id, p.name, p.sort_order, ps.id, ps.label, ps.sort_order, ps.is_won, ps.is_lost;

comment on view reporting.pipeline_snapshot is
  'Current deal count and dollars per pipeline stage (every non-archived stage, '
  'including empty ones). Order by pipeline_order, stage_order.';

-- ============================================================
-- 4. weekly_kpis: the team's weekly numbers, last 26 weeks
-- ============================================================
create or replace view reporting.weekly_kpis as
with w as (
  select g::date as week_start
  from generate_series(date_trunc('week', now()) - interval '25 weeks',
                       date_trunc('week', now()), interval '7 days') g
),
entries as (   -- real stage moves only (backfill rows would inflate later stages)
  select h.changed_at, ps.is_contract, ps.is_won, ps.is_lost, ps.label, p.name as pipeline
  from deal_stage_history h
  join deals d on d.id = h.deal_id and d.deleted_at is null
  join pipeline_stages ps on ps.id = h.to_stage_id
  join pipelines p on p.id = ps.pipeline_id
  where not h.is_backfill
)
select w.week_start,
       (select count(*) from deals d where d.deleted_at is null
          and d.created_at >= w.week_start and d.created_at < w.week_start + 7) as new_deals,
       (select count(*) from inbound_events ie
          where ie.error is null and (ie.result->>'created_deal')::boolean
            and ie.received_at >= w.week_start and ie.received_at < w.week_start + 7) as new_lc_leads,
       (select count(*) from proposals o join deals d on d.id = o.deal_id and d.deleted_at is null
          where o.proposal_date >= w.week_start and o.proposal_date < w.week_start + 7) as proposals_sent,
       (select count(distinct o.deal_id) from proposals o join deals d on d.id = o.deal_id and d.deleted_at is null
          where o.proposal_date >= w.week_start and o.proposal_date < w.week_start + 7) as deals_proposed,
       (select sum(o.proposal_amount) from proposals o join deals d on d.id = o.deal_id and d.deleted_at is null
          where o.proposal_date >= w.week_start and o.proposal_date < w.week_start + 7) as proposal_dollars,
       (select count(*) from entries e where e.is_contract
          and e.changed_at >= w.week_start and e.changed_at < w.week_start + 7) as contracts_signed,
       (select count(*) from entries e where e.is_won
          and e.changed_at >= w.week_start and e.changed_at < w.week_start + 7) as deals_won,
       (select count(*) from entries e where e.is_lost
          and e.changed_at >= w.week_start and e.changed_at < w.week_start + 7) as deals_lost,
       (select count(*) from entries e where e.pipeline = '02. Acquisitions' and e.label = 'Declined'
          and e.changed_at >= w.week_start and e.changed_at < w.week_start + 7) as declined,
       nd.no_deal,
       case when nl.n > 0 then round(100.0 * nd.no_deal / nl.n, 1) end as no_deal_pct,
       (select count(*) from activities a left join dispositions disp on disp.id = a.disposition_id
          where coalesce(disp.counts_as_attempt, a.channel in ('call', 'sms', 'email', 'voicemail'))
            and a.activity_date >= w.week_start and a.activity_date < w.week_start + 7) as touches,
       (select count(*) from activities a join dispositions disp on disp.id = a.disposition_id
          where disp.counts_as_conversation
            and a.activity_date >= w.week_start and a.activity_date < w.week_start + 7) as conversations
from w
cross join lateral (
  select count(*) as no_deal from entries e
  where e.pipeline = '02. Acquisitions' and e.label = 'No Deal'
    and e.changed_at >= w.week_start and e.changed_at < w.week_start + 7
) nd
cross join lateral (
  select count(*) as n from inbound_events ie
  where ie.error is null and (ie.result->>'created_deal')::boolean
    and ie.received_at >= w.week_start and ie.received_at < w.week_start + 7
) nl;

comment on view reporting.weekly_kpis is
  'Team KPIs per week (Monday start, UTC), last 26 weeks including the current partial '
  'week. new_lc_leads = new deals created by LaunchControl/Zapier ingest; new_deals = '
  'all deals created. proposals_sent counts proposals rows by proposal_date. contracts_signed / '
  'deals_won / deals_lost / declined / no_deal count deals ENTERING those stages. '
  'no_deal_pct = VA lead quality (No Deal / new_lc_leads), same as the dashboard.';

-- ============================================================
-- 5. team_activity_weekly: per user per week
-- ============================================================
create or replace view reporting.team_activity_weekly as
with acts as (
  select date_trunc('week', a.activity_date)::date as week_start, a.user_id,
         count(*) filter (where coalesce(disp.counts_as_attempt,
                                         a.channel in ('call', 'sms', 'email', 'voicemail'))) as touches,
         count(*) filter (where a.channel = 'call') as calls,
         count(*) filter (where a.channel = 'sms') as texts,
         count(*) filter (where a.channel = 'email') as emails,
         count(*) filter (where a.channel = 'voicemail') as voicemails,
         count(*) filter (where disp.counts_as_contact) as contacts,
         count(*) filter (where disp.counts_as_conversation) as conversations,
         coalesce(sum(a.duration_seconds), 0) as talk_seconds
  from activities a
  left join dispositions disp on disp.id = a.disposition_id
  where a.activity_date >= date_trunc('week', now()) - interval '25 weeks'
  group by 1, 2
),
offs as (
  select date_trunc('week', o.proposal_date)::date as week_start, o.created_by as user_id, count(*) as proposals_sent
  from proposals o join deals d on d.id = o.deal_id and d.deleted_at is null
  where o.proposal_date >= date_trunc('week', now()) - interval '25 weeks'
  group by 1, 2
),
done as (
  select date_trunc('week', t.completed_at)::date as week_start, coalesce(t.assigned_to, t.updated_by) as user_id,
         count(*) as tasks_completed
  from tasks t
  where t.completed and t.deleted_at is null
    and t.completed_at >= date_trunc('week', now()) - interval '25 weeks'
  group by 1, 2
),
k as (
  select week_start, user_id from acts union
  select week_start, user_id from offs union
  select week_start, user_id from done
)
select k.week_start,
       k.user_id,
       coalesce(pr.full_name, case when k.user_id is null then '(system / import)' else '(unknown user)' end) as user_name,
       pr.role,
       coalesce(a.touches, 0) as touches,
       coalesce(a.calls, 0) as calls,
       coalesce(a.texts, 0) as texts,
       coalesce(a.emails, 0) as emails,
       coalesce(a.voicemails, 0) as voicemails,
       coalesce(a.contacts, 0) as contacts,
       coalesce(a.conversations, 0) as conversations,
       coalesce(a.talk_seconds, 0) as talk_seconds,
       coalesce(o.proposals_sent, 0) as proposals_sent,
       coalesce(t.tasks_completed, 0) as tasks_completed
from k
left join profiles pr on pr.id = k.user_id
left join acts a on a.week_start = k.week_start and a.user_id is not distinct from k.user_id
left join offs o on o.week_start = k.week_start and o.user_id is not distinct from k.user_id
left join done t on t.week_start = k.week_start and t.user_id is not distinct from k.user_id;

comment on view reporting.team_activity_weekly is
  'Per user per week (Monday start, UTC), last 26 weeks: touches by channel, contacts, '
  'conversations, proposals they logged, tasks completed. Rows only for weeks with activity. '
  'user_id null = automated / imported activity (e.g. LaunchControl ingest).';

-- ============================================================
-- 6. cracks: things that slipped through
-- ============================================================
create or replace view reporting.cracks as
with live as (
  select d.*, ps.label as stage_label, p.name as pipeline_name,
         s.full_name as contact_name,
         not coalesce(ps.is_won or ps.is_lost, false) as is_open
  from deals d
  left join pipeline_stages ps on ps.id = d.stage_id
  left join pipelines p on p.id = d.pipeline_id
  left join contacts s on s.id = d.primary_contact_id
  where d.deleted_at is null
),
latest as (
  select distinct on (o.deal_id) o.deal_id, o.id, o.proposal_amount, o.proposal_date, o.proposal_status
  from proposals o order by o.deal_id, o.proposal_date desc, o.created_at desc
)
-- proposal-stage deal with no proposal recorded
select 'proposal_stage_no_proposal'::text as issue, l.id as deal_id, l.contact_name, l.pipeline_name as pipeline,
       l.stage_label as stage, 'In ' || l.stage_label || ' but no proposal is logged' as detail,
       (select max(h.changed_at)::date from deal_stage_history h
        where h.deal_id = l.id and h.to_stage_id = l.stage_id) as since
from live l
where l.pipeline_name = '02. Acquisitions'
  and l.stage_label in ('Proposal Presented', 'Verbal Acceptance', 'Counter-Proposal Received')
  and not exists (select 1 from proposals o where o.deal_id = l.id)

union all
-- latest proposal still out after 7 days with no touch since
select 'proposal_no_follow_up', l.id, l.contact_name, l.pipeline_name, l.stage_label,
       'Proposal of $' || to_char(lt.proposal_amount, 'FM999,999,990') || ' (' || lt.proposal_status
         || ') sent ' || (current_date - lt.proposal_date) || ' days ago, no call/text/email since',
       lt.proposal_date
from live l
join latest lt on lt.deal_id = l.id
where l.is_open and not l.is_parked
  and lt.proposal_status in ('sent', 'countered')
  and lt.proposal_date < current_date - 7
  and not exists (select 1 from activities a
                  where a.deal_id = l.id and a.channel in ('call', 'sms', 'email', 'voicemail')
                    and a.activity_date::date > lt.proposal_date)

union all
-- deal's proposal_price disagrees with its latest logged proposal
select 'proposal_price_mismatch', l.id, l.contact_name, l.pipeline_name, l.stage_label,
       'Deal proposal price $' || to_char(l.proposal_price, 'FM999,999,990') || ' but latest logged proposal is $'
         || to_char(lt.proposal_amount, 'FM999,999,990'),
       lt.proposal_date
from live l
join latest lt on lt.deal_id = l.id
where l.proposal_price is not null and l.proposal_price <> lt.proposal_amount

union all
-- open, not parked, no open task (same rule as the dashboard's "needs next step")
select 'no_next_step', l.id, l.contact_name, l.pipeline_name, l.stage_label,
       'Open deal with no open task', coalesce(l.last_contact_date, l.created_at::date)
from live l
where l.is_open and not l.is_parked   -- same rule as public.deals_missing_next_step
  and not exists (select 1 from tasks t
                  where t.deal_id = l.id and not t.completed and t.deleted_at is null)

union all
-- tasks more than 7 days overdue
select 'overdue_task', l.id, l.contact_name, l.pipeline_name, l.stage_label,
       count(*) || ' task(s) overdue more than 7 days, oldest: ' || (array_agg(t.title order by t.due_date))[1],
       min(t.due_date)
from live l
join tasks t on t.deal_id = l.id and not t.completed and t.deleted_at is null
where l.is_open and t.due_date < current_date - 7
group by l.id, l.contact_name, l.pipeline_name, l.stage_label

union all
-- open, not parked, not in Drip, and nobody has touched it in 21+ days
select 'stale', l.id, l.contact_name, l.pipeline_name, l.stage_label,
       case when l.last_contact_date is null then 'Never contacted, created ' || (current_date - l.created_at::date) || ' days ago'
            else 'No contact in ' || (current_date - l.last_contact_date) || ' days' end,
       coalesce(l.last_contact_date, l.created_at::date)
from live l
where l.is_open and not l.is_parked
  and l.stage_label is distinct from 'Couldn''t Agree On Number - Drip'
  and coalesce(l.last_contact_date, l.created_at::date) < current_date - 21

union all
-- under contract with no expected close date
select 'contract_no_close_date', l.id, l.contact_name, l.pipeline_name, l.stage_label,
       'Under contract but no expected close date', l.signed_contract_date
from live l
join pipeline_stages ps on ps.id = l.stage_id
where (ps.is_contract or l.pipeline_name = '03. Due Diligence')
  and l.is_open and l.expected_close_date is null;

comment on view reporting.cracks is
  'Reconciliation list: one row per problem per deal. issue = proposal_stage_no_proposal | '
  'proposal_no_follow_up (7 days) | proposal_price_mismatch | no_next_step | overdue_task '
  '(7+ days) | stale (21+ days, Drip excluded) | contract_no_close_date. since = when '
  'the problem started (best estimate). A deal can appear under several issues.';

-- ============================================================
-- 7. Access
-- ============================================================
revoke all on all tables in schema reporting from public, anon, authenticated;

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'reporting_reader') then
    create role reporting_reader nologin;
  end if;
end $$;

comment on role reporting_reader is
  'Read-only access to the reporting schema views and nothing else. NOLOGIN: grant it to '
  'a login role for a scheduled report or a direct (psql) connection.';

grant usage on schema reporting to reporting_reader, service_role;
grant select on all tables in schema reporting to reporting_reader, service_role;

commit;
