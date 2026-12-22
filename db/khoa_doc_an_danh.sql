-- Thu hẹp quyền đọc bằng khoá anon (khoá này nằm trong mã JS của trang web, ai cũng lấy được). Chạy 1 lần trong Supabase SQL Editor;
-- chạy lại an toàn. Booth >= 0.0.22 và trang web KHÔNG cần các quyền bị bỏ ở đây: mọi số liệu đều đi qua API.

-- app_configs: chỉ hai khoá booth theo dõi trực tiếp (giá / cấu hình chung, tính năng bật theo máy). Trước đây đọc được cả báo cáo tiền
-- mặt từng phòng (report:<máy>), tên máy (booth_machines), tỉ lệ xúc xắc.
drop policy if exists "app_configs_public_read" on public.app_configs;
create policy "app_configs_public_read" on public.app_configs
    for select to anon using (key in ('app', 'device_features'));

-- payments: booth hỏi trạng thái đơn qua API từ 0.0.22, không đọc thẳng bảng nữa.
drop policy if exists "payments_public_read_status" on public.payments;

-- payment_codes: quyền cũ còn sót, ai cũng đọc được mọi mã chưa dùng (và SĐT khách đổi voucher tích điểm).
drop policy if exists "payment_codes_public_read" on public.payment_codes;
-- mobile_uploads: tính năng tải ảnh từ điện thoại đã gỡ.
drop policy if exists "mobile_uploads_public_read" on public.mobile_uploads;

-- Kiểm lại: chỉ còn thấy các policy dưới đây cho role anon.
select tablename, policyname, cmd, qual from pg_policies where schemaname = 'public' and 'anon' = any(roles) order by 1;
