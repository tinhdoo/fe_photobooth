import { getSupabaseAdmin, handleOptions, json, methodNotAllowed } from '../lib/supabase.js';
import { requireActiveAdmin, dauPin } from '../lib/auth.js';
import { suaCauHinhApp } from '../lib/cauHinh.js';
import { clientIp, docLuot, giayKhoa, chotLuot } from '../lib/rateLimit.js';

const DEFAULT_CONFIG = {
    price: 60000,
    print_price: 20000,
    mobile_price: 30000,
    mobile_print_price: 10000,
    price_schedule: '[]',
    session_timeout: 600,
    mobile_session_timeout: 300,
    countdown: 5,
    camera_mode: 'webcam',
    hot_folder: 'C:/Photobooth_Input',
    brand_text_primary: '#7B5E43',
    brand_text_secondary: '#5E6B78',
};

// Chỉ giá gói và giá in thêm của booth. Giá điện thoại là sản phẩm riêng: nếu đổi nó cũng đóng dấu thì mốc
// lịch 'một lần' đang chạy cho giá booth bị huỷ theo -> giá khách trả ở booth đổi bất ngờ.
const PRICE_KEYS = ['price', 'print_price'];

// Khoá do server tự ghi (ẩn booth, mốc xoá doanh thu, đổi khung / hình nền). Client gửi lên chỉ có thể là bản CŨ đọc lúc mở
// trang: nhận vào là booth vừa ẩn hiện lại, booth đang mở không tải lại khung mới.
const KHOA_SERVER = ['hidden_booths', 'revenue_reset_at', 'frame_revision', 'frame_revision_layout', 'branding_revision',
    'price_updated_at', 'updated_at', 'pin_nv'];

const PIN_HOP_LE = /^\d{4,8}$/;
const PIN_SAI_TOI_DA = 10;
const PIN_SAI_CA_MANG = 40;
const PIN_CUA_SO_MS = 15 * 60 * 1000;

// Booth hỏi PIN nhân viên vừa nhập có đúng không. Mỗi máy chỉ hỏi tới khi đúng một lần rồi tự nhớ (src/utils/pinNhanVien.js).
async function kiemPin(req, res, supabase, cfg) {
    // Mỗi máy đếm riêng: cả quán chung một mạng, một máy bấm sai không được khoá PIN đúng ở máy khác. Trần theo mạng chặn dò PIN
    // bằng mã máy bịa.
    const mang = `pinbooth:${clientIp(req)}`;
    const may = String(req.body?.device_id || '').replace(/[^\w-]/g, '').slice(0, 64);
    const khoaDem = [[`${mang}:${may}`, PIN_SAI_TOI_DA], [mang, PIN_SAI_CA_MANG]];
    const dangKhoa = (giay) => json(res, 429, { error: `Nhập sai PIN quá nhiều lần. Thử lại sau ${Math.ceil(giay / 60)} phút.` });
    const docs = await Promise.all(khoaDem.map(([k]) => docLuot(supabase, k)));
    let khoa = Math.max(...khoaDem.map(([k, han], i) => giayKhoa(docs[i], k, han)));
    if (khoa > 0) return dangKhoa(khoa);
    const pin = String(req.body?.pin || '');
    const dung = !!cfg.pin_nv && PIN_HOP_LE.test(pin) && dauPin(pin) === cfg.pin_nv;
    khoa = Math.max(...await Promise.all(khoaDem.map(([k, han], i) => chotLuot(supabase, k, han, PIN_CUA_SO_MS, !dung, docs[i]))));
    if (khoa > 0) return dangKhoa(khoa);
    return json(res, 200, { dung, v: cfg.pin_nv || '' });
}

// Không trả ra ngoài, không ghi vào bản sao trên kho công khai (GET mở cho mọi người).
const KHOA_BI_MAT = ['staff_pin', 'mode_switch_password'];
const boBiMat = (cfg) => {
    const o = { ...cfg };
    KHOA_BI_MAT.forEach((k) => { delete o[k]; });
    return o;
};

async function resolveBucket(supabase) {
    const configuredBucket = process.env.SUPABASE_BUCKET || 'tomato';
    const { data, error } = await supabase.storage.listBuckets();
    if (error) throw error;

    const buckets = Array.isArray(data) ? data : [];
    if (buckets.some((item) => item.name === configuredBucket)) return configuredBucket;
    if (buckets.length > 0) return buckets[0].name;
    return configuredBucket;
}

async function readConfig(supabase, bucket) {
    const { data: row, error: dbError } = await supabase
        .from('app_configs')
        .select('config')
        .eq('key', 'app')
        .maybeSingle();

    // Supabase lỗi tạm mà trả giá mặc định 60.000 (200 OK) là mọi booth chép giá đó về. Báo lỗi thì booth giữ giá đang có.
    if (dbError && !/Could not find the table|does not exist/i.test(dbError.message || '')) throw dbError;

    if (!dbError && row?.config && typeof row.config === 'object' && Object.keys(row.config).length > 0) {
        return {
            ...DEFAULT_CONFIG,
            ...row.config,
        };
    }

    const { data, error } = await supabase.storage
        .from(bucket)
        .download('config/app.json');

    if (error) return { ...DEFAULT_CONFIG };

    try {
        return {
            ...DEFAULT_CONFIG,
            ...JSON.parse(await data.text()),
        };
    } catch {
        return { ...DEFAULT_CONFIG };
    }
}

async function ghiBanSao(supabase, bucket, config) {
    const sao = boBiMat(config);
    delete sao.pin_nv; // kho công khai; dấu của PIN 4-8 số dò ngược được
    delete sao.hidden_booths;
    const payload = Buffer.from(JSON.stringify(sao, null, 2), 'utf8');
    const { error } = await supabase.storage
        .from(bucket)
        .upload('config/app.json', payload, {
            contentType: 'application/json',
            upsert: true,
        });

    if (error) throw error;
}

export default async function handler(req, res) {
    if (handleOptions(req, res)) return;
    res.setHeader('Cache-Control', 'no-store, max-age=0');

    try {
        const supabase = getSupabaseAdmin();
        const bucket = await resolveBucket(supabase);

        if (req.method === 'GET') {
            return json(res, 200, boBiMat(await readConfig(supabase, bucket)));
        }

        if (req.method === 'POST') {
            if (req.body?.action === 'kiem_pin') return kiemPin(req, res, supabase, await readConfig(supabase, bucket));
            // Lưu cấu hình CHỈ admin đã đăng nhập. Booth tự kéo giá, lịch giá, thời gian phiên, hình nền
            // từ đây (CLOUD_SYNC_KEYS) -> trước 2026-10-06 ai cũng POST được là đổi giá / hình nền của MỌI
            // booth. GET vẫn mở (booth đọc không có token).
            if (!(await requireActiveAdmin(req, res, supabase))) return undefined;
            const { staff_pin_moi: pinMoi, ...body } = req.body || {};
            KHOA_SERVER.forEach((k) => { delete body[k]; });
            if (pinMoi !== undefined) {
                if (!PIN_HOP_LE.test(String(pinMoi))) return json(res, 400, { error: 'PIN gồm 4 đến 8 chữ số.' });
                body.pin_nv = dauPin(pinMoi);
            }
            const now = new Date().toISOString();
            const tron = (hienTai) => {
                const current = { ...DEFAULT_CONFIG, ...hienTai };
                const next = {
                    ...current,
                    ...body,
                    updated_at: now,
                };
                // Mốc đổi GIÁ GỐC (server tự đóng, không nhận từ client). Booth bỏ qua mốc lịch giá đã chạy
                // TRƯỚC mốc này (getCurrentPricing, _apply_due_price_schedule). Trước 2026-10-08 một mốc
                // 'một lần' đã qua đè giá gốc mãi mãi: sửa giá trong Cài đặt không có tác dụng gì.
                const doiGia = PRICE_KEYS.some((key) => body[key] !== undefined && String(body[key]) !== String(current[key] ?? ''));
                if (doiGia) next.price_updated_at = now;
                else if (current.price_updated_at) next.price_updated_at = current.price_updated_at;
                else delete next.price_updated_at;
                return next;
            };
            const daLuu = await suaCauHinhApp(supabase, tron, () => readConfig(supabase, bucket));
            const next = daLuu || tron(await readConfig(supabase, bucket)); // chưa có bảng: chỉ còn bản trong storage
            try {
                await ghiBanSao(supabase, bucket, next);
            } catch (e) {
                // Database đã lưu thì booth đã nhận giá mới: báo "lưu lỗi" vì bản sao hỏng là báo sai.
                if (!daLuu) throw e;
                console.warn('Config storage backup failed:', e?.message || e);
            }
            return json(res, 200, boBiMat(next));
        }

        return methodNotAllowed(res);
    } catch (error) {
        console.error('Config API failed:', error);
        return json(res, 500, { error: error.message || 'Config API failed' });
    }
}
