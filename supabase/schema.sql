-- MFP Vouchers — Supabase database.
-- Who may do what is enforced here (Row Level Security), not just hidden in the page:
--   accountant: everything
--   staff:      enter and edit vouchers; never approvals or settings; never the voucher number,
--               the payment/receipt bank account, or the payment bank-line description
--   worker:     the Mac mini reader: takes photo-reading jobs and answers them

create extension if not exists pgcrypto with schema extensions;

-- ---------- people ----------
create table public.profiles (
  id uuid primary key references auth.users on delete cascade,
  username text unique not null,
  name text not null,
  role text not null check (role in ('accountant','staff','worker')),
  created_at timestamptz not null default now()
);
alter table public.profiles enable row level security;

create or replace function public.my_role() returns text
language sql stable security definer set search_path = public as
$$ select role from public.profiles where id = auth.uid() $$;
revoke all on function public.my_role() from public, anon;
grant execute on function public.my_role() to authenticated;

create policy profiles_read on public.profiles for select to authenticated
  using (public.my_role() in ('accountant','staff') or id = auth.uid());

-- Create a login (used by Claude when setting up, and by the accountant later).
-- Logins are a username; the app turns "tommy" into tommy@mfp-vouchers.app behind the scenes. No email is ever sent.
create or replace function public.admin_create_user(p_username text, p_password text, p_name text, p_role text)
returns uuid language plpgsql security definer set search_path = public, auth, extensions as $$
declare uid uuid := gen_random_uuid(); em text := lower(trim(p_username)) || '@mfp-vouchers.app';
begin
  if auth.uid() is not null and public.my_role() is distinct from 'accountant' then
    raise exception 'Only the accountant can add people.';
  end if;
  if p_role not in ('accountant','staff','worker') then raise exception 'Unknown role %', p_role; end if;
  if length(p_password) < 8 then raise exception 'Password must be at least 8 characters.'; end if;
  insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
    raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
    confirmation_token, email_change, email_change_token_new, recovery_token)
  values ('00000000-0000-0000-0000-000000000000', uid, 'authenticated', 'authenticated', em,
    crypt(p_password, gen_salt('bf')), now(),
    '{"provider":"email","providers":["email"]}', jsonb_build_object('name', p_name), now(), now(), '', '', '', '');
  insert into auth.identities (id, user_id, provider_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
  values (gen_random_uuid(), uid, uid::text, jsonb_build_object('sub', uid::text, 'email', em, 'email_verified', true),
    'email', now(), now(), now());
  insert into public.profiles (id, username, name, role) values (uid, lower(trim(p_username)), p_name, p_role);
  return uid;
end $$;
revoke all on function public.admin_create_user(text,text,text,text) from public, anon;
grant execute on function public.admin_create_user(text,text,text,text) to authenticated;

-- ---------- the voucher book: one row per document (vouchers/…, approved/…, settings/…) ----------
create sequence public.docs_rev;
create table public.docs (
  path text primary key check (path ~ '^[A-Za-z0-9_.~:@+-]+(/[A-Za-z0-9_.~:@+-]+)*$'),
  data jsonb,
  deleted boolean not null default false,
  rev bigint not null default nextval('public.docs_rev'),
  updated_at timestamptz not null default now(),
  updated_by uuid default auth.uid()
);
create index docs_rev_idx on public.docs (rev);
alter table public.docs enable row level security;

create policy docs_read on public.docs for select to authenticated
  using (public.my_role() in ('accountant','staff'));
create policy docs_insert on public.docs for insert to authenticated
  with check (public.my_role() = 'accountant'
    or (public.my_role() = 'staff' and path !~ '^(approved|settings)(/|$)'));
create policy docs_update on public.docs for update to authenticated
  using (public.my_role() = 'accountant'
    or (public.my_role() = 'staff' and path !~ '^(approved|settings)(/|$)'))
  with check (public.my_role() = 'accountant'
    or (public.my_role() = 'staff' and path !~ '^(approved|settings)(/|$)'));
-- No delete policy: the app marks rows deleted, so every phone sees the change.

create or replace function public.docs_before_write() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  prev jsonb; vtype text; bank_side text; before_line jsonb; new_lines jsonb;
begin
  new.rev := nextval('public.docs_rev');
  new.updated_at := now();
  new.updated_by := auth.uid();
  if new.deleted then new.data := null; end if;

  if public.my_role() = 'staff' and new.path ~ '^vouchers/[^/]+$' then
    if new.deleted and exists (select 1 from public.docs
        where path = 'approved/' || split_part(new.path, '/', 2) and not deleted) then
      raise exception 'Only the accountant can delete an approved voucher.';
    end if;
    if not new.deleted and new.data is not null then
      select case when d.deleted then null else d.data end into prev from public.docs d where d.path = new.path;
      -- voucher number: the accountant's
      new.data := jsonb_set(new.data, '{no}', to_jsonb(coalesce(prev->>'no', '')));
      -- bank account of a payment/receipt (and a payment's bank-line text): the accountant's
      vtype := coalesce(new.data->>'type', prev->>'type');
      if vtype in ('payment','receipt') and jsonb_typeof(new.data->'lines') = 'array' then
        bank_side := case when vtype = 'receipt' then 'Dr' else 'Cr' end;
        if prev is not null and prev->>'type' = vtype and jsonb_typeof(prev->'lines') = 'array' then
          select l into before_line from jsonb_array_elements(prev->'lines') l
            where l->>'side' = bank_side and coalesce((l->>'deduct')::boolean, false) = false limit 1;
        end if;
        select coalesce(jsonb_agg(
          case when l->>'side' = bank_side and coalesce((l->>'deduct')::boolean, false) = false
            then l || jsonb_build_object('account', coalesce(before_line->>'account', ''),
                                         'category', coalesce(before_line->>'category', ''))
                   || case when vtype = 'payment'
                        then jsonb_build_object('description', coalesce(before_line->>'description', ''))
                        else '{}'::jsonb end
            else l end order by ord), '[]'::jsonb)
          into new_lines
          from jsonb_array_elements(new.data->'lines') with ordinality t(l, ord);
        new.data := jsonb_set(new.data, '{lines}', new_lines);
      end if;
    end if;
  end if;
  return new;
end $$;
create trigger docs_before_write before insert or update on public.docs
  for each row execute function public.docs_before_write();

-- ---------- settings only the accountant sees: the Google Sheet (Apps Script) link and its secret ----------
create table public.app_config (
  id int primary key default 1 check (id = 1),
  apps_script_url text not null default '',
  apps_script_secret text not null default encode(extensions.gen_random_bytes(18), 'base64'),
  updated_at timestamptz not null default now()
);
insert into public.app_config (id) values (1);
alter table public.app_config enable row level security;
create policy app_config_read on public.app_config for select to authenticated using (public.my_role() = 'accountant');
create policy app_config_update on public.app_config for update to authenticated
  using (public.my_role() = 'accountant') with check (public.my_role() = 'accountant');

-- ---------- photo reading: the page asks, the Mac mini answers ----------
create table public.ai_jobs (
  id uuid primary key default gen_random_uuid(),
  created_by uuid not null default auth.uid() references auth.users on delete cascade,
  prompt text not null,
  images jsonb,
  status text not null default 'pending' check (status in ('pending','running','done','failed','cancelled')),
  result jsonb,
  error_code text,
  error text,
  created_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz
);
create index ai_jobs_pending_idx on public.ai_jobs (created_at) where status = 'pending';
alter table public.ai_jobs enable row level security;
create policy ai_jobs_insert on public.ai_jobs for insert to authenticated
  with check (created_by = auth.uid() and public.my_role() in ('accountant','staff') and status = 'pending');
create policy ai_jobs_read on public.ai_jobs for select to authenticated
  using (created_by = auth.uid() or public.my_role() = 'worker');
create policy ai_jobs_update on public.ai_jobs for update to authenticated
  using (created_by = auth.uid() or public.my_role() = 'worker')
  with check (created_by = auth.uid() or public.my_role() = 'worker');

-- The reader takes the oldest waiting job (two readers never take the same one).
create or replace function public.claim_ai_job() returns setof public.ai_jobs
language plpgsql security definer set search_path = public as $$
begin
  if public.my_role() is distinct from 'worker' then raise exception 'Only the reader can take jobs.'; end if;
  -- jobs nobody collected are cleared after a day; their photos straight away when finished
  delete from public.ai_jobs where created_at < now() - interval '1 day';
  update public.ai_jobs set status = 'failed', error_code = 'upstream_error',
         error = 'The reader on the Mac mini stopped while reading. Tap Read again.', images = null, finished_at = now()
   where status = 'running' and started_at < now() - interval '10 minutes';
  return query
    update public.ai_jobs set status = 'running', started_at = now()
     where id = (select id from public.ai_jobs where status = 'pending'
                  order by created_at for update skip locked limit 1)
    returning *;
end $$;
revoke all on function public.claim_ai_job() from public, anon;
grant execute on function public.claim_ai_job() to authenticated;

-- The reader says it is alive every 30 seconds, so the page can tell when the Mac mini is off.
create table public.reader_status (
  id text primary key,
  seen_at timestamptz not null default now(),
  model text,
  model_loaded boolean not null default false,
  note text
);
alter table public.reader_status enable row level security;
create policy reader_status_read on public.reader_status for select to authenticated using (true);
create policy reader_status_write on public.reader_status for insert to authenticated with check (public.my_role() = 'worker');
create policy reader_status_update on public.reader_status for update to authenticated
  using (public.my_role() = 'worker') with check (public.my_role() = 'worker');

-- ---------- photos and PDFs ----------
insert into storage.buckets (id, name, public, file_size_limit)
values ('files', 'files', false, 26214400)
on conflict (id) do nothing;

create policy files_read on storage.objects for select to authenticated
  using (bucket_id = 'files' and public.my_role() in ('accountant','staff'));
create policy files_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'files' and public.my_role() in ('accountant','staff','worker'));
create policy files_delete on storage.objects for delete to authenticated
  using (bucket_id = 'files' and (public.my_role() = 'accountant' or owner_id = auth.uid()::text));

-- ---------- start over (accountant): every voucher, approval and file; settings stay ----------
create or replace function public.reset_vouchers() returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if public.my_role() is distinct from 'accountant' then raise exception 'Only the accountant can start over.'; end if;
  update public.docs set deleted = true where not deleted and path !~ '^settings(/|$)';
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function public.reset_vouchers() from public, anon;
grant execute on function public.reset_vouchers() to authenticated;

-- trigger function: not callable from the API
revoke all on function public.docs_before_write() from public, anon, authenticated;
