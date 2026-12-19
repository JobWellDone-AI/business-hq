-- ============================================================
-- 0005: contact channels, pipelines, tags, custom fields
-- Run AFTER 0004, in the Supabase SQL editor (paste top-to-bottom).
--
-- Additive only. Legacy columns stay in place until the UI, importer and
-- lead-sheet export are switched over (then dropped in a later migration):
--   contacts.primary_phone / secondary_phone / email  → contact_phones / contact_emails
--   deals.pipeline_stage_id (lookup_values)           → deals.pipeline_id + stage_id
--
-- Until then, transition triggers (section 7) keep the new structures in
-- step with code that still writes the legacy columns (current web build,
-- older Tauri builds, importer). Drop them together with the legacy columns.
--
-- Purge compatibility (0004): every new child of contacts/deals cascades on
-- delete, so purge_all_leads() keeps working unchanged.
--
-- pg-safeupdate: every UPDATE/DELETE below has a WHERE clause.
--
-- Runs in one transaction: any error rolls the whole migration back.
--
-- ------------------------------------------------------------
-- ROLLBACK (only if no app code depends on 0005 yet):
--   begin;
--   drop trigger if exists trg_deals_sync_legacy_stage on deals;
--   drop trigger if exists trg_contacts_sync_legacy_channels on contacts;
--   drop function if exists sync_legacy_deal_stage();
--   drop function if exists sync_legacy_contact_channels();
--   drop function if exists upsert_legacy_phone(uuid, text, boolean, text, uuid);
--   drop function if exists upsert_legacy_email(uuid, text, boolean, text, uuid);
--   alter table deals drop constraint if exists deals_stage_in_pipeline_fk;
--   alter table deals drop column if exists pipeline_id, drop column if exists stage_id,
--     drop column if exists is_parked, drop column if exists parked_until,
--     drop column if exists parked_reason, drop column if exists custom_fields;
--   alter table contacts drop column if exists custom_fields;
--   drop table if exists deal_tags, contact_tags, tags, field_definitions,
--     pipeline_stages, pipelines, contact_emails, contact_phones;
--   drop function if exists normalize_phone_e164(text);
--   commit;
-- Legacy columns are never touched by 0005, so rollback loses nothing that
-- existed before it. Data entered ONLY into the new tables (tags, extra
-- phones, custom fields) would be lost — back up first.
-- ============================================================

begin;

-- ============================================================
-- 1. Phone normalization helper
-- ============================================================
-- US-centric: 10 digits → +1XXXXXXXXXX, 11 digits starting with 1 → +1…,
-- an explicit leading '+' with 8–15 digits is kept as international.
-- Anything else (extensions, junk, short numbers) returns NULL; the original
-- text is always kept in contact_phones.raw, so nothing is lost.
create or replace function normalize_phone_e164(p_raw text)
returns text
language plpgsql
immutable
as $$
declare
  d text := regexp_replace(coalesce(p_raw, ''), '\D', '', 'g');
begin
  if length(d) = 10 and left(d, 1) between '2' and '9' then
    return '+1' || d;
  elsif length(d) = 11 and left(d, 1) = '1' then
    return '+' || d;
  elsif btrim(p_raw) like '+%' and length(d) between 8 and 15 and left(d, 1) <> '0' then
    return '+' || d;
  end if;
  return null;
end;
$$;

-- ============================================================
-- 2. Contact channels
-- ============================================================
create table contact_phones (
    id uuid primary key default uuid_generate_v4(),
    contact_id uuid not null references contacts(id) on delete cascade,
    phone_e164 text check (phone_e164 ~ '^\+[1-9][0-9]{7,14}$'),  -- NULL = couldn't normalize; see raw
    raw text not null check (btrim(raw) <> ''),                     -- as entered / imported
    label text not null default 'other'
        check (label in ('mobile', 'landline', 'other')),
    status text not null default 'unknown'
        check (status in ('unknown', 'good', 'wrong', 'dnc', 'disconnected')),
    is_primary boolean not null default false,
    source text,   -- legacy_primary | legacy_secondary | import | manual | launchcontrol
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    created_by uuid references auth.users(id),
    updated_by uuid references auth.users(id),
    deleted_at timestamptz
);

create table contact_emails (
    id uuid primary key default uuid_generate_v4(),
    contact_id uuid not null references contacts(id) on delete cascade,
    email text not null check (email = lower(btrim(email)) and email <> ''),
    label text not null default 'other'
        check (label in ('personal', 'work', 'other')),
    status text not null default 'unknown'
        check (status in ('unknown', 'good', 'bounced', 'unsubscribed')),
    is_primary boolean not null default false,
    source text,   -- legacy | import | manual | launchcontrol
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    created_by uuid references auth.users(id),
    updated_by uuid references auth.users(id),
    deleted_at timestamptz
);

-- ============================================================
-- 3. Pipelines + stages
-- ============================================================
create table pipelines (
    id uuid primary key default uuid_generate_v4(),
    name text not null unique,
    sort_order integer not null default 0,
    is_default boolean not null default false,   -- where legacy stage writes and unrouted leads land
    is_archived boolean not null default false,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    created_by uuid references auth.users(id),
    updated_by uuid references auth.users(id)
);

create table pipeline_stages (
    id uuid primary key default uuid_generate_v4(),
    pipeline_id uuid not null references pipelines(id),
    label text not null,
    sort_order integer not null default 0,
    is_won boolean not null default false,
    is_lost boolean not null default false,
    is_contract boolean not null default false,  -- "Under Contract": touches_to_contract KPI (0006)
    is_archived boolean not null default false,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    created_by uuid references auth.users(id),
    updated_by uuid references auth.users(id),
    unique (pipeline_id, label),
    unique (pipeline_id, id),                    -- target of deals' (pipeline_id, stage_id) FK
    check (not (is_won and is_lost))
);

-- ============================================================
-- 4. Tags
-- ============================================================
create table tags (
    id uuid primary key default uuid_generate_v4(),
    label text not null,
    color text,
    is_archived boolean not null default false,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    created_by uuid references auth.users(id),
    updated_by uuid references auth.users(id)
);

-- Join rows are hard-deleted when a tag is removed (like deal_contacts);
-- tags themselves are archived, never deleted.
create table contact_tags (
    contact_id uuid references contacts(id) on delete cascade,
    tag_id uuid references tags(id),
    created_at timestamptz not null default now(),
    created_by uuid references auth.users(id),
    primary key (contact_id, tag_id)
);

create table deal_tags (
    deal_id uuid references deals(id) on delete cascade,
    tag_id uuid references tags(id),
    created_at timestamptz not null default now(),
    created_by uuid references auth.users(id),
    primary key (deal_id, tag_id)
);

-- ============================================================
-- 5. Custom fields
-- ============================================================
create table field_definitions (
    id uuid primary key default uuid_generate_v4(),
    entity text not null check (entity in ('contact', 'deal')),
    key text not null check (key ~ '^[a-z][a-z0-9_]*$'),   -- key inside custom_fields jsonb
    label text not null,
    field_type text not null
        check (field_type in ('text', 'number', 'date', 'select', 'multiselect', 'bool', 'url')),
    options jsonb not null default '[]' check (jsonb_typeof(options) = 'array'),  -- select/multiselect choices
    sort_order integer not null default 0,
    is_archived boolean not null default false,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    created_by uuid references auth.users(id),
    updated_by uuid references auth.users(id),
    unique (entity, key)
);

alter table contacts
    add column custom_fields jsonb not null default '{}'
        check (jsonb_typeof(custom_fields) = 'object');

alter table deals
    add column custom_fields jsonb not null default '{}'
        check (jsonb_typeof(custom_fields) = 'object'),
    add column pipeline_id uuid references pipelines(id),
    add column stage_id uuid references pipeline_stages(id),
    add column is_parked boolean not null default false,
    add column parked_until date,
    add column parked_reason text,
    -- stage must belong to the deal's pipeline (MATCH SIMPLE: skipped while either is NULL)
    add constraint deals_stage_in_pipeline_fk
        foreign key (pipeline_id, stage_id) references pipeline_stages(pipeline_id, id);

-- ============================================================
-- 6. Backfill
-- ============================================================

-- ---- 6a. phones: primary, then secondary unless it duplicates primary ----
-- Soft-deleted contacts' phones are copied as soft-deleted, so phone dedupe
-- (Phase 3) never matches a deleted contact, and restoring is one UPDATE.
insert into contact_phones
    (contact_id, phone_e164, raw, is_primary, source, created_at, created_by, deleted_at)
select s.id, normalize_phone_e164(s.primary_phone), btrim(s.primary_phone),
       true, 'legacy_primary', s.created_at, s.created_by, s.deleted_at
from contacts s
where nullif(btrim(s.primary_phone), '') is not null;

insert into contact_phones
    (contact_id, phone_e164, raw, is_primary, source, created_at, created_by, deleted_at)
select s.id, normalize_phone_e164(s.secondary_phone), btrim(s.secondary_phone),
       nullif(btrim(s.primary_phone), '') is null,   -- secondary becomes primary if there is none
       'legacy_secondary', s.created_at, s.created_by, s.deleted_at
from contacts s
where nullif(btrim(s.secondary_phone), '') is not null
  and coalesce(normalize_phone_e164(s.secondary_phone), btrim(s.secondary_phone))
      is distinct from
      coalesce(normalize_phone_e164(s.primary_phone), nullif(btrim(s.primary_phone), ''));

-- ---- 6b. emails ----
insert into contact_emails
    (contact_id, email, is_primary, source, created_at, created_by, deleted_at)
select s.id, lower(btrim(s.email)), true, 'legacy', s.created_at, s.created_by, s.deleted_at
from contacts s
where nullif(btrim(s.email), '') is not null;

-- ---- 6c. default pipeline + stages copied from lookup_values ----
insert into pipelines (name, sort_order, is_default)
values ('Land Acquisition', 10, true);

insert into pipeline_stages
    (pipeline_id, label, sort_order, is_won, is_lost, is_contract, is_archived, created_at)
select p.id, lv.label, lv.sort_order,
       lower(lv.label) = 'closed',
       lower(lv.label) = 'dead',
       lower(lv.label) = 'under contract',
       lv.is_archived, lv.created_at
from lookup_values lv
cross join pipelines p
where lv.category = 'pipeline_stage'
  and p.is_default;

-- ---- 6d. point deals at the new stages ----
-- Bypass the updated_at trigger so this bookkeeping write doesn't make every
-- deal look freshly edited. Re-enabled right after (and rolled back with the
-- transaction on any error).
alter table deals disable trigger trg_deals_updated;

update deals d
set pipeline_id = ps.pipeline_id,
    stage_id    = ps.id
from lookup_values lv
join pipeline_stages ps on ps.label = lv.label
join pipelines p        on p.id = ps.pipeline_id and p.is_default
where d.pipeline_stage_id = lv.id;

alter table deals enable trigger trg_deals_updated;

-- ============================================================
-- 7. Transition triggers (drop together with the legacy columns)
-- ============================================================

-- ---- 7a. deals: keep pipeline_stage_id <-> (pipeline_id, stage_id) in step ----
-- Legacy writers set pipeline_stage_id; new writers set stage_id. Whichever
-- changed wins; the other side is mapped by label within the default pipeline.
create or replace function sync_legacy_deal_stage()
returns trigger
language plpgsql
as $$
declare
  legacy_changed boolean;
  stage_changed  boolean;
  v_legacy_id    uuid;
begin
  if tg_op = 'INSERT' then
    legacy_changed := new.pipeline_stage_id is not null and new.stage_id is null;
    stage_changed  := new.stage_id is not null and new.pipeline_stage_id is null;
  else
    legacy_changed := new.pipeline_stage_id is distinct from old.pipeline_stage_id
                      and new.stage_id is not distinct from old.stage_id;
    stage_changed  := new.stage_id is distinct from old.stage_id
                      and new.pipeline_stage_id is not distinct from old.pipeline_stage_id;
  end if;

  if legacy_changed then
    select ps.pipeline_id, ps.id into new.pipeline_id, new.stage_id
    from lookup_values lv
    join pipeline_stages ps on ps.label = lv.label
    join pipelines p        on p.id = ps.pipeline_id and p.is_default
    where lv.id = new.pipeline_stage_id;
    -- legacy stage cleared (or label not found) → new columns cleared too
  elsif stage_changed then
    -- Only default-pipeline stages have a legacy equivalent; deals moved into
    -- other pipelines keep their last legacy stage.
    select lv.id into v_legacy_id
    from pipeline_stages ps
    join pipelines p     on p.id = ps.pipeline_id and p.is_default
    join lookup_values lv on lv.category = 'pipeline_stage' and lv.label = ps.label
    where ps.id = new.stage_id;
    if found then
      new.pipeline_stage_id := v_legacy_id;
    elsif new.stage_id is null then
      new.pipeline_stage_id := null;
    end if;
    if new.stage_id is not null and new.pipeline_id is null then
      select ps.pipeline_id into new.pipeline_id from pipeline_stages ps where ps.id = new.stage_id;
    end if;
  end if;
  return new;
end;
$$;

create trigger trg_deals_sync_legacy_stage
  before insert or update of pipeline_stage_id, stage_id on deals
  for each row execute function sync_legacy_deal_stage();

-- ---- 7b. contacts: mirror legacy phone/email writes into the channel tables ----
-- One-way (legacy → new). Never deletes: a replaced number stays as a
-- non-primary row so its history/status survives. Phase 1 code writes the
-- new tables directly and also keeps the legacy columns filled until drop.
create or replace function upsert_legacy_phone(
  p_contact uuid, p_raw text, p_make_primary boolean, p_source text, p_user uuid)
returns void
language plpgsql
as $$
declare
  v_e164 text := normalize_phone_e164(p_raw);
  v_id   uuid;
begin
  select id into v_id
  from contact_phones
  where contact_id = p_contact
    and deleted_at is null
    and (phone_e164 = v_e164 or (v_e164 is null and phone_e164 is null and raw = p_raw))
  limit 1;

  if p_make_primary then
    update contact_phones set is_primary = false
    where contact_id = p_contact and is_primary and deleted_at is null
      and id is distinct from v_id;
  end if;

  if v_id is null then
    insert into contact_phones (contact_id, phone_e164, raw, is_primary, source, created_by)
    values (p_contact, v_e164, p_raw, p_make_primary, p_source, p_user);
  elsif p_make_primary then
    update contact_phones set is_primary = true, updated_by = p_user
    where id = v_id and not is_primary;
  end if;
end;
$$;

create or replace function upsert_legacy_email(
  p_contact uuid, p_raw text, p_make_primary boolean, p_source text, p_user uuid)
returns void
language plpgsql
as $$
declare
  v_email text := lower(btrim(p_raw));
  v_id    uuid;
begin
  select id into v_id
  from contact_emails
  where contact_id = p_contact and deleted_at is null and email = v_email
  limit 1;

  if p_make_primary then
    update contact_emails set is_primary = false
    where contact_id = p_contact and is_primary and deleted_at is null
      and id is distinct from v_id;
  end if;

  if v_id is null then
    insert into contact_emails (contact_id, email, is_primary, source, created_by)
    values (p_contact, v_email, p_make_primary, p_source, p_user);
  elsif p_make_primary then
    update contact_emails set is_primary = true, updated_by = p_user
    where id = v_id and not is_primary;
  end if;
end;
$$;

create or replace function sync_legacy_contact_channels()
returns trigger
language plpgsql
as $$
declare
  v_user uuid := coalesce(new.updated_by, new.created_by, auth.uid());
begin
  if nullif(btrim(new.primary_phone), '') is not null
     and (tg_op = 'INSERT' or new.primary_phone is distinct from old.primary_phone) then
    perform upsert_legacy_phone(new.id, btrim(new.primary_phone), true, 'legacy_primary', v_user);
  end if;

  if nullif(btrim(new.secondary_phone), '') is not null
     and (tg_op = 'INSERT' or new.secondary_phone is distinct from old.secondary_phone) then
    perform upsert_legacy_phone(
      new.id, btrim(new.secondary_phone),
      not exists (select 1 from contact_phones
                  where contact_id = new.id and is_primary and deleted_at is null),
      'legacy_secondary', v_user);
  end if;

  if nullif(btrim(new.email), '') is not null
     and (tg_op = 'INSERT' or new.email is distinct from old.email) then
    perform upsert_legacy_email(new.id, new.email, true, 'legacy', v_user);
  end if;

  return null;
end;
$$;

create trigger trg_contacts_sync_legacy_channels
  after insert or update of primary_phone, secondary_phone, email on contacts
  for each row execute function sync_legacy_contact_channels();

-- ============================================================
-- 8. updated_at triggers
-- ============================================================
do $$
declare t text;
begin
  foreach t in array array['contact_phones','contact_emails','pipelines',
                           'pipeline_stages','tags','field_definitions']
  loop
    execute format(
      'create trigger trg_%1$s_updated before update on %1$s
       for each row execute function set_updated_at();', t);
  end loop;
end $$;

-- ============================================================
-- 9. Indexes
-- ============================================================
create index idx_contact_phones_contact on contact_phones(contact_id);
create index idx_contact_phones_e164   on contact_phones(phone_e164) where deleted_at is null;  -- inbound dedupe
create unique index uq_contact_phones_contact_e164
    on contact_phones(contact_id, phone_e164) where deleted_at is null and phone_e164 is not null;
create unique index uq_contact_phones_one_primary
    on contact_phones(contact_id) where is_primary and deleted_at is null;

create index idx_contact_emails_contact on contact_emails(contact_id);
create index idx_contact_emails_email  on contact_emails(email) where deleted_at is null;
create unique index uq_contact_emails_contact_email
    on contact_emails(contact_id, email) where deleted_at is null;
create unique index uq_contact_emails_one_primary
    on contact_emails(contact_id) where is_primary and deleted_at is null;

create unique index uq_pipelines_one_default on pipelines(is_default) where is_default;
-- pipeline_stages(pipeline_id) is covered by unique(pipeline_id, label)

create unique index uq_tags_label on tags(lower(label));
create index idx_contact_tags_tag on contact_tags(tag_id);
create index idx_deal_tags_tag   on deal_tags(tag_id);

create index idx_contacts_custom_fields on contacts using gin (custom_fields);
create index idx_deals_custom_fields   on deals   using gin (custom_fields);
create index idx_deals_pipeline_stage  on deals(pipeline_id, stage_id) where deleted_at is null;
create index idx_deals_stage_id        on deals(stage_id);
create index idx_deals_parked_until    on deals(parked_until) where is_parked;

-- ============================================================
-- 10. Row-Level Security (same starter policies as 0001)
-- ============================================================
-- Spelled out (not in the loop) so the Supabase SQL editor's RLS check
-- can see them; it can't read statements built with execute format().
alter table contact_phones    enable row level security;
alter table contact_emails    enable row level security;
alter table pipelines         enable row level security;
alter table pipeline_stages   enable row level security;
alter table tags              enable row level security;
alter table contact_tags       enable row level security;
alter table deal_tags         enable row level security;
alter table field_definitions enable row level security;

do $$
declare t text;
begin
  foreach t in array array[
    'contact_phones','contact_emails','pipelines','pipeline_stages',
    'tags','contact_tags','deal_tags','field_definitions'
  ]
  loop
    execute format(
      'create policy "auth read %1$s" on %1$s for select
         using (auth.role() = ''authenticated'');', t);
    execute format(
      'create policy "auth insert %1$s" on %1$s for insert
         with check (auth.uid() is not null);', t);
    execute format(
      'create policy "auth update %1$s" on %1$s for update
         using (auth.role() = ''authenticated'');', t);
  end loop;
end $$;

-- Join rows have no deleted_at; removing a tag needs a real DELETE (as 0003).
create policy "auth delete contact_tags" on contact_tags
  for delete using (auth.role() = 'authenticated');

create policy "auth delete deal_tags" on deal_tags
  for delete using (auth.role() = 'authenticated');

commit;
