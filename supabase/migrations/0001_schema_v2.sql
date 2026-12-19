-- ============================================================
-- Schema v2 (Supabase / PostgreSQL)
-- Cloud-primary CRM schema (first written for a real-estate business)
--
-- Changes vs. original ChatGPT schema:
--   * Property fields folded into deals (no separate properties table)
--   * deal_contacts join table (co-owners, spouses, trusts, heirs)
--   * Audit columns (created_by / updated_by) on all business tables
--   * Auto-updating updated_at via trigger
--   * Soft delete (deleted_at) instead of hard delete
--   * Derived money is NOT stored: projected spread = generated column,
--     realized revenue = view
--   * Row-Level Security enabled with starter policies
--
-- Run order: paste top-to-bottom in the Supabase SQL editor.
-- ============================================================

create extension if not exists "uuid-ossp";

-- ---------- Users / profiles (linked to Supabase auth) ----------
-- Supabase manages auth.users. We keep an app-level profile with a role.
create table profiles (
    id uuid primary key references auth.users(id) on delete cascade,
    full_name text not null,
    email text unique,
    role text not null default 'owner',   -- 'owner' | 'admin' | 'va'
    is_active boolean not null default true,
    created_at timestamptz not null default now()
);

-- ---------- Customizable lookup values ----------
create table lookup_values (
    id uuid primary key default uuid_generate_v4(),
    category text not null,   -- pipeline_stage | deal_strategy | lead_temperature | lead_source | task_type | priority
    label text not null,
    sort_order integer not null default 0,
    is_default boolean not null default false,
    is_archived boolean not null default false,
    created_at timestamptz not null default now(),
    unique(category, label)
);

-- ---------- Shared audit column helper ----------
-- Every business table below includes:
--   created_at, updated_at, created_by, updated_by, deleted_at
-- updated_at is maintained by trigger; deleted_at NULL = live row.

-- ---------- Contacts (contacts) ----------
create table contacts (
    id uuid primary key default uuid_generate_v4(),
    full_name text not null,
    primary_phone text,
    secondary_phone text,
    email text,
    mailing_address text,
    lead_source_id uuid references lookup_values(id),
    notes text,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    created_by uuid references auth.users(id),
    updated_by uuid references auth.users(id),
    deleted_at timestamptz
);

-- ---------- Realtors ----------
create table realtors (
    id uuid primary key default uuid_generate_v4(),
    full_name text not null,
    brokerage text,
    phone text,
    email text,
    office_location text,
    states_served text,
    counties_served text,
    specialties text,
    rating integer check (rating between 1 and 5),
    last_contacted date,
    notes text,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    created_by uuid references auth.users(id),
    updated_by uuid references auth.users(id),
    deleted_at timestamptz
);

-- ---------- Title companies ----------
create table title_companies (
    id uuid primary key default uuid_generate_v4(),
    company_name text not null,
    contact_person text,
    phone text,
    email text,
    address text,
    average_closing_cost numeric(12,2),
    notes text,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    created_by uuid references auth.users(id),
    updated_by uuid references auth.users(id),
    deleted_at timestamptz
);

-- ---------- Buyers ----------
create table buyers (
    id uuid primary key default uuid_generate_v4(),
    full_name text not null,
    phone text,
    email text,
    preferred_counties text,
    preferred_acreage text,
    preferred_price_range text,
    buyer_type text,
    notes text,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    created_by uuid references auth.users(id),
    updated_by uuid references auth.users(id),
    deleted_at timestamptz
);

-- ---------- Deals (property folded in) ----------
create table deals (
    id uuid primary key default uuid_generate_v4(),
    -- primary contact kept inline for convenience; co-owners via deal_contacts
    primary_contact_id uuid references contacts(id),
    realtor_id uuid references realtors(id),
    title_company_id uuid references title_companies(id),
    pipeline_stage_id uuid references lookup_values(id),
    deal_strategy_id uuid references lookup_values(id),
    lead_temperature_id uuid references lookup_values(id),

    -- property fields (folded in)
    property_type_id uuid references lookup_values(id),  -- Residential | Commercial | Recreational | Agricultural | Other
    county text,
    state text,
    apn text,
    acreage numeric(12,4),
    property_address text,
    property_description text,

    -- money inputs (only inputs are stored)
    asking_price numeric(12,2),
    proposal_price numeric(12,2),
    estimated_resale_price numeric(12,2),
    buy_price numeric(12,2),
    sell_price numeric(12,2),
    assignment_fee numeric(12,2),

    -- derived, auto-maintained by Postgres (never drifts, never manually set)
    projected_gross_spread numeric(12,2)
        generated always as (estimated_resale_price - proposal_price) stored,

    -- key dates
    last_contact_date date,
    signed_contract_date date,
    expected_close_date date,
    actual_close_date date,

    status_notes text,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    created_by uuid references auth.users(id),
    updated_by uuid references auth.users(id),
    deleted_at timestamptz
);

-- ---------- Deal ↔ Contact link (co-owners / trusts / heirs) ----------
create table deal_contacts (
    deal_id uuid references deals(id) on delete cascade,
    contact_id uuid references contacts(id) on delete cascade,
    role_on_title text,   -- e.g. 'owner', 'co-owner', 'trustee', 'heir', 'spouse', 'POA'
    created_at timestamptz not null default now(),
    primary key (deal_id, contact_id)
);

-- ---------- Tasks ----------
create table tasks (
    id uuid primary key default uuid_generate_v4(),
    deal_id uuid references deals(id) on delete cascade,
    contact_id uuid references contacts(id),
    assigned_to uuid references auth.users(id),
    task_type_id uuid references lookup_values(id),
    priority_id uuid references lookup_values(id),
    title text not null,
    due_date date,
    completed boolean not null default false,
    completed_at timestamptz,
    notes text,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    created_by uuid references auth.users(id),
    updated_by uuid references auth.users(id),
    deleted_at timestamptz
);

-- ---------- Activities (timeline) ----------
create table activities (
    id uuid primary key default uuid_generate_v4(),
    deal_id uuid references deals(id) on delete cascade,
    contact_id uuid references contacts(id),
    user_id uuid references auth.users(id),
    activity_type text not null,   -- call | text | voicemail | email | proposal | note | status_change
    activity_date timestamptz not null default now(),
    summary text,
    details text,
    created_at timestamptz not null default now()
);

-- ---------- Proposals (history) ----------
create table proposals (
    id uuid primary key default uuid_generate_v4(),
    deal_id uuid references deals(id) on delete cascade,
    proposal_amount numeric(12,2) not null,
    proposal_date date not null default current_date,
    proposal_status text default 'sent',   -- sent | declined | countered | accepted
    counter_amount numeric(12,2),
    notes text,
    created_at timestamptz not null default now(),
    created_by uuid references auth.users(id)
);

-- ---------- Buyer interest (buyer ↔ deal) ----------
create table buyer_interest (
    id uuid primary key default uuid_generate_v4(),
    deal_id uuid references deals(id) on delete cascade,
    buyer_id uuid references buyers(id),
    interest_status text default 'interested',  -- interested | reviewing | proposal_made | buyer_under_contract | passed
    proposed_price numeric(12,2),
    last_contacted date,
    notes text,
    created_at timestamptz not null default now(),
    unique(deal_id, buyer_id)
);

-- ---------- Documents ----------
create table documents (
    id uuid primary key default uuid_generate_v4(),
    deal_id uuid references deals(id) on delete cascade,
    document_type text,
    file_name text not null,
    file_url text,           -- Supabase Storage path
    notes text,
    uploaded_at timestamptz not null default now(),
    uploaded_by uuid references auth.users(id)
);

-- ============================================================
-- Derived revenue as a VIEW (cross-table logic — not a stored column)
-- ============================================================
create view deal_financials as
select
    d.id as deal_id,
    d.projected_gross_spread,
    case
        when ls.label = 'Wholesale'    then d.assignment_fee
        when ls.label = 'Double Close' then d.sell_price - d.buy_price
        else null
    end as realized_revenue
from deals d
left join lookup_values ls on d.deal_strategy_id = ls.id
where d.deleted_at is null;

-- ============================================================
-- updated_at trigger
-- ============================================================
create or replace function set_updated_at()
returns trigger as $$
begin
    new.updated_at = now();
    return new;
end;
$$ language plpgsql;

do $$
declare t text;
begin
  foreach t in array array['contacts','realtors','title_companies','buyers','deals','tasks']
  loop
    execute format(
      'create trigger trg_%1$s_updated before update on %1$s
       for each row execute function set_updated_at();', t);
  end loop;
end $$;

-- ============================================================
-- Indexes
-- ============================================================
create index idx_deals_stage        on deals(pipeline_stage_id);
create index idx_deals_county_state  on deals(county, state);
create index idx_deals_last_contact  on deals(last_contact_date);
create index idx_deals_not_deleted   on deals(deleted_at) where deleted_at is null;
create index idx_tasks_due_completed on tasks(due_date, completed);
create index idx_activities_deal     on activities(deal_id, activity_date desc);
create index idx_buyer_interest_deal on buyer_interest(deal_id);
create index idx_deal_contacts_contact on deal_contacts(contact_id);

-- ============================================================
-- Row-Level Security (starter policies for a small trusted team)
-- Everyone authenticated can read/write; tighten later per role.
-- Hard DELETE is not granted — deletion happens via deleted_at (soft delete).
-- ============================================================
do $$
declare t text;
begin
  foreach t in array array[
    'profiles','lookup_values','contacts','realtors','title_companies',
    'buyers','deals','deal_contacts','tasks','activities','proposals',
    'buyer_interest','documents'
  ]
  loop
    execute format('alter table %I enable row level security;', t);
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

-- ============================================================
-- Seed default lookup values
-- ============================================================
insert into lookup_values (category, label, sort_order, is_default) values
('pipeline_stage','New Lead',10,true),
('pipeline_stage','Contacted',20,true),
('pipeline_stage','Proposal To Make',30,true),
('pipeline_stage','Due Diligence',40,true),
('pipeline_stage','Proposal Sent',50,true),
('pipeline_stage','Negotiating',60,true),
('pipeline_stage','Verbal Acceptance',70,true),
('pipeline_stage','Under Contract',80,true),
('pipeline_stage','Marketing',90,true),
('pipeline_stage','Buyer Under Contract',100,true),
('pipeline_stage','Closed',110,true),
('pipeline_stage','Dead',120,true),
('deal_strategy','Wholesale',10,true),
('deal_strategy','Double Close',20,true),
('deal_strategy','Traditional Flip',30,true),
('deal_strategy','Subdivision',40,true),
('deal_strategy','Entitlement',50,true),
('deal_strategy','Contact Finance',60,true),
('deal_strategy','Hold',70,true),
('deal_strategy','Mobile Home Installation',80,true),
('deal_strategy','Other',90,true),
('property_type','Residential',10,true),
('property_type','Commercial',20,true),
('property_type','Recreational',30,true),
('property_type','Agricultural',40,true),
('property_type','Other',50,true),
('lead_temperature','Hot',10,true),
('lead_temperature','Warm',20,true),
('lead_temperature','Cold',30,true),
('lead_temperature','Nurture',40,true),
('lead_temperature','Dead',50,true),
('lead_source','Launch Control',10,true),
('lead_source','Smarter Contact',20,true),
('lead_source','Direct Mail',30,true),
('lead_source','Cold Calling',40,true),
('lead_source','Facebook',50,true),
('lead_source','Referral',60,true),
('task_type','Call Contact',10,true),
('task_type','Call Realtor',20,true),
('task_type','Call County',30,true),
('task_type','Run Comps',40,true),
('task_type','Send Contract',50,true),
('task_type','Order Photos',60,true),
('task_type','Review Title',70,true),
('task_type','Follow Up',80,true),
('priority','High',10,true),
('priority','Medium',20,true),
('priority','Low',30,true);
