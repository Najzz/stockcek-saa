-- Jalankan sekali di Supabase SQL Editor.
-- Tabel hanya dapat diakses backend menggunakan service role.
create table if not exists public.app_secrets (
  secret_name text primary key,
  ciphertext text not null,
  iv text not null,
  auth_tag text not null,
  updated_at timestamptz not null default now()
);
alter table public.app_secrets enable row level security;
revoke all on public.app_secrets from anon, authenticated;
