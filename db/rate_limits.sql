-- Bộ đếm chống dò mã thanh toán / mật khẩu / PIN (lib/rateLimit.js). Thiếu bảng này thì vẫn chạy nhưng chỉ đếm trong bộ nhớ từng
-- máy chủ, dễ né. Chạy lại nhiều lần không sao.
create table if not exists rate_limits (
  key text primary key,
  count integer not null default 0,
  reset_at timestamptz not null
);
alter table rate_limits enable row level security;  -- không có policy: chỉ service role đọc / ghi
