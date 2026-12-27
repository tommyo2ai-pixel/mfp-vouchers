-- The Supabase database image has no login or file-storage tables until those services start.
-- These small stand-ins let supabase/schema.sql load in the throwaway test database. Never run on the real one.
create table if not exists auth.identities (
  id uuid primary key, user_id uuid references auth.users on delete cascade, provider_id text, identity_data jsonb,
  provider text, last_sign_in_at timestamptz, created_at timestamptz, updated_at timestamptz);
grant all on auth.identities to postgres;
create schema if not exists storage;
create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint);
create table storage.objects (id serial primary key, bucket_id text references storage.buckets, name text, owner_id text);
alter table storage.objects enable row level security;
grant usage on schema storage to postgres, authenticated, anon;
alter table storage.buckets owner to postgres;
alter table storage.objects owner to postgres;
grant all on storage.objects to authenticated, anon;
grant usage on all sequences in schema storage to authenticated, anon;
