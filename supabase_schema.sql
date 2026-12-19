create extension if not exists pgcrypto;

create table if not exists payments (
  id uuid primary key default gen_random_uuid(),
  session_id text,
  code text unique not null,
  amount integer not null default 0,
  status text not null default 'pending',
  provider text not null default 'sepay',
  bank text,
  account_number text,
  transaction_reference text,
  raw_payload jsonb,
  created_at timestamptz not null default now(),
  paid_at timestamptz,
  expires_at timestamptz
);

create index if not exists payments_code_idx on payments (code);
create index if not exists payments_session_id_idx on payments (session_id);
create index if not exists payments_status_idx on payments (status);

alter table payments enable row level security;

-- Kiosk <= 0.0.21 đọc thẳng trạng thái đơn QR bằng khoá anon nên còn cần policy này. Từ 0.0.22 kiosk hỏi
-- qua GET /api/sepay-orders?code= -> khi MỌI booth đã lên >= 0.0.22 thì xoá policy (chỉ giữ dòng drop):
-- ai có khoá anon (nằm trong mã trang web) đều đọc được toàn bộ đơn chuyển khoản.
-- Không cho khoá anon đọc: booth (>= 0.0.22) hỏi trạng thái đơn qua API /api/sepay-orders.
drop policy if exists "payments_public_read_status" on payments;

-- Inserts/updates are intentionally server-only through Vercel API using
-- SUPABASE_SERVICE_ROLE_KEY, so no anon insert/update policy is created.

create table if not exists app_configs (
  key text primary key default 'app',
  config jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

alter table app_configs enable row level security;

drop policy if exists "app_configs_public_read" on app_configs;
create policy "app_configs_public_read"
on app_configs
for select
to anon
using (key in ('app', 'device_features'));

insert into app_configs (key, config)
values ('app', '{}'::jsonb)
on conflict (key) do nothing;

create table if not exists payment_codes (
  id uuid primary key default gen_random_uuid(),
  code text unique not null,
  value integer not null default 0,
  is_used boolean not null default false,
  expires_at timestamptz,
  used_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists payment_codes_code_idx on payment_codes (code);
create index if not exists payment_codes_is_used_idx on payment_codes (is_used);
create index if not exists payment_codes_expires_at_idx on payment_codes (expires_at);

alter table payment_codes enable row level security;

-- KHÔNG mở anon read cho payment_codes: mã thanh toán là bí mật (= tiền). Nếu cho anon SELECT,
-- bất kỳ ai có anon key (nhúng sẵn trong bundle frontend) đều đọc được TOÀN BỘ mã chưa dùng
-- rồi tự redeem, vô hiệu hoá mọi phân quyền/truy vết. Mọi truy cập đi qua Vercel API bằng
-- SUPABASE_SERVICE_ROLE_KEY (bypass RLS) nên KHÔNG cần policy anon nào.
drop policy if exists "payment_codes_public_read" on payment_codes;

create table if not exists devices (
  id uuid primary key default gen_random_uuid(),
  device_id text unique not null,
  name text,
  mode text not null default 'payment',
  last_active timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists devices_device_id_idx on devices (device_id);
create index if not exists devices_last_active_idx on devices (last_active);

alter table devices enable row level security;

drop policy if exists "devices_public_read" on devices;
create policy "devices_public_read"
on devices
for select
to anon
using (true);

-- Device registration, edit, and delete are server-only through Vercel API using
-- SUPABASE_SERVICE_ROLE_KEY.

create table if not exists mobile_uploads (
  id uuid primary key default gen_random_uuid(),
  session_uuid text not null,
  slot_index integer,
  url text not null,
  public_id text,
  created_at timestamptz not null default now()
);

alter table mobile_uploads add column if not exists slot_index integer;

create index if not exists mobile_uploads_session_uuid_idx on mobile_uploads (session_uuid);
create index if not exists mobile_uploads_session_slot_idx on mobile_uploads (session_uuid, slot_index);
create index if not exists mobile_uploads_created_at_idx on mobile_uploads (created_at);

alter table mobile_uploads enable row level security;

drop policy if exists "mobile_uploads_public_read" on mobile_uploads;
create policy "mobile_uploads_public_read"
on mobile_uploads
for select
to anon
using (true);

-- Mobile uploads are inserted server-side through Vercel API using
-- SUPABASE_SERVICE_ROLE_KEY.

create table if not exists photo_sessions (
  id uuid primary key default gen_random_uuid(),
  uuid text unique not null,
  layout_id text,
  composite_url text,
  composite_public_id text,
  photos jsonb not null default '[]'::jsonb,
  payment_method text,
  amount integer not null default 0,
  meta_data jsonb not null default '{}'::jsonb,
  status text not null default 'active',
  created_at timestamptz not null default now(),
  expires_at timestamptz
);

create index if not exists photo_sessions_uuid_idx on photo_sessions (uuid);
create index if not exists photo_sessions_created_at_idx on photo_sessions (created_at);
create index if not exists photo_sessions_expires_at_idx on photo_sessions (expires_at);

alter table photo_sessions enable row level security;

-- KHÔNG cho anon đọc (2026-10-06): trình duyệt không đọc thẳng bảng này — album khách đi qua
-- GET /api/sessions?id= (service role). Policy đọc công khai cũ để lộ mọi album, số tiền, meta.
drop policy if exists "photo_sessions_public_read" on photo_sessions;

-- Photo sessions are inserted/updated server-side through Vercel API using
-- SUPABASE_SERVICE_ROLE_KEY.

do $$
begin
  alter publication supabase_realtime add table public.app_configs;
exception
  when duplicate_object then null;
  when undefined_object then null;
end $$;

do $$
begin
  alter publication supabase_realtime add table public.devices;
exception
  when duplicate_object then null;
  when undefined_object then null;
end $$;

do $$
begin
  alter publication supabase_realtime add table public.payments;
exception
  when duplicate_object then null;
  when undefined_object then null;
end $$;

do $$
begin
  alter publication supabase_realtime add table public.mobile_uploads;
exception
  when duplicate_object then null;
  when undefined_object then null;
end $$;

do $$
begin
  alter publication supabase_realtime add table public.payment_codes;
exception
  when duplicate_object then null;
  when undefined_object then null;
end $$;

do $$
begin
  alter publication supabase_realtime add table public.photo_sessions;
exception
  when duplicate_object then null;
  when undefined_object then null;
end $$;

-- Đếm số lần thử SAI theo IP (nhập mã thanh toán, đăng nhập) — lib/rateLimit.js. Không policy:
-- chỉ service role (Vercel API) đọc/ghi. Cron dọn mã hằng ngày xoá dòng đã hết hạn.
create table if not exists rate_limits (
  key text primary key,
  count integer not null default 0,
  reset_at timestamptz not null
);

alter table rate_limits enable row level security;

-- Xúc xắc ưu đãi (trang /admin/xuc-xac) — xem db/xuc_xac.sql. Chỉ service role (Vercel API) đọc/ghi.
create table if not exists public.dice_rolls (
  id uuid primary key default gen_random_uuid(),
  face smallint not null check (face between 1 and 6),
  uu_dai text,
  staff_username text not null,
  staff_name text,
  created_at timestamptz not null default now()
);
create index if not exists dice_rolls_created_at_idx on public.dice_rolls (created_at desc);
create index if not exists dice_rolls_staff_idx on public.dice_rolls (staff_username, created_at desc);
alter table public.dice_rolls enable row level security;
