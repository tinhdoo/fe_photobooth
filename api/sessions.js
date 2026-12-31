import { getSupabaseAdmin, handleOptions, json, methodNotAllowed } from '../lib/supabase.js';
import { deleteR2Object, isR2Configured, listR2Keys } from '../lib/r2.js';
import { requireActiveAdmin } from '../lib/auth.js';
import { SESSION_ID_RE } from '../lib/uploads.js';

async function resolveBucket(supabase) {
    const configuredBucket = process.env.SUPABASE_BUCKET || 'tomato';
    const { data, error } = await supabase.storage.listBuckets();
    if (error) throw error;

    const buckets = Array.isArray(data) ? data : [];
    if (buckets.some((item) => item.name === configuredBucket)) return configuredBucket;
    if (buckets.length > 0) return buckets[0].name;
    return configuredBucket;
}

function isMissingTable(error) {
    // Không bắt chữ "schema cache": mất kết nối DB cũng có chữ đó (PGRST002) -> lượt trả về như đã lưu mà không có dòng nào.
    return /Could not find the table|does not exist/i.test(error?.message || '');
}

// Thời hạn album/QR = 48 giờ. Đổi 1 chỗ này là áp cho: đặt expires_at khi tạo, kiểm tra truy
// cập, và cron dọn ảnh -> luôn nhất quán.
const SESSION_MAX_AGE_MS = 48 * 60 * 60 * 1000;
// Cron dọn ảnh: mỗi nhóm chừng này lượt, và dừng bước dọn lượt sau 35 s để các bước sau còn chạy trong hạn 60 s (vercel.json).
const CLEANUP_CHUNK = 20;
const CLEANUP_SESSION_MS = 35 * 1000;

// Hết hạn nếu BẤT KỲ: đã bị cron đánh dấu 'expired'; HOẶC có expires_at và đã quá; HOẶC (DỰ PHÒNG
// khi expires_at null - session bản cũ) created_at đã quá 48h. Khớp đúng logic cron cleanup ->
// chặn truy cập NGAY tại mốc 48h, không chờ cron, không lọt session thiếu expires_at.
function isSessionExpired(row) {
    if (!row) return false;
    if (row.status === 'expired') return true;
    const now = Date.now();
    if (row.expires_at && new Date(row.expires_at).getTime() < now) return true;
    if (row.created_at && (new Date(row.created_at).getTime() + SESSION_MAX_AGE_MS) < now) return true;
    return false;
}

function normalizeSession(row) {
    if (!row) return null;

    const expired = isSessionExpired(row);
    return {
        id: row.id,
        uuid: row.uuid,
        layout_id: row.layout_id,
        composite_url: row.composite_url,
        composite_public_id: row.composite_public_id,
        photos: Array.isArray(row.photos) ? row.photos : [],
        payment_method: row.payment_method,
        amount: row.amount,
        meta_data: row.meta_data || {},
        status: expired ? 'expired' : (row.status || 'active'),
        created_at: row.created_at,
        expires_at: row.expires_at,
    };
}

// Album công khai (?id= trong QR) và phản hồi POST của kiosk: chỉ những gì trang album (ViewPage) cần.
// Trước 2026-10-08 trả nguyên dòng: ai có mã album là đọc được số tiền, phương thức trả, mã giảm giá,
// mã đơn QR, vết máy đọc tiền, mã máy... trong meta_data. Danh sách đầy đủ chỉ còn ở nhánh admin.
function albumPhoto(photo) {
    if (!photo || typeof photo !== 'object') return photo;
    return { url: photo.url || null, video_url: photo.video_url || null, type: photo.type || null };
}

function albumSession(row) {
    const full = normalizeSession(row);
    if (!full) return null;
    // Hết hạn: ảnh đã/đang bị dọn -> chỉ báo trạng thái (ViewPage hiện "Liên kết đã hết hạn").
    if (full.status === 'expired') {
        return { uuid: full.uuid, status: 'expired', created_at: full.created_at, expires_at: full.expires_at };
    }
    const meta = full.meta_data || {};
    return {
        uuid: full.uuid,
        layout_id: full.layout_id,
        composite_url: full.composite_url,
        photos: full.photos.map(albumPhoto),
        meta_data: {
            layout_id: meta.layout_id,
            frame_url: meta.frame_url,
            frame_config: meta.frame_config,
            photo_positions: meta.photo_positions,
        },
        status: full.status,
        created_at: full.created_at,
        expires_at: full.expires_at,
    };
}

// Giá một lượt chụp hợp lệ: 0 (sự kiện) .. 10 triệu. Số âm từng lọt vào doanh thu (trừ bớt tiền thật).
const MAX_SESSION_AMOUNT = 10000000;

// Khung nhiều nhất 9 ô; 24 là dư. Không giới hạn thì một POST ghi mảng tuỳ ý vào DB và vào danh sách cron xoá.
const MAX_SESSION_PHOTOS = 24;

// Kiosk gửi lần 2 (ảnh gốc + video) vài phút sau lần 1. Quá cửa sổ này không còn lần gửi hợp lệ nào.
const SESSION_FILL_WINDOW_MS = 3 * 60 * 60 * 1000;

// Số đo độ mượt của lượt (booth >= 0.0.32, src/utils/doMuot.js). POST không đăng nhập -> chặn cỡ để không ai
// nhồi dữ liệu rác vào meta_data: quá cỡ thì bỏ các lượt hỏng gửi kèm (truoc), vẫn quá thì bỏ hẳn.
const DO_MUOT_TOI_DA = 16000;
function gonDoMuot(meta) {
    if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return {};
    const dm = meta.do_muot;
    if (dm === undefined) return meta;
    if (!dm || typeof dm !== 'object' || Array.isArray(dm)) {
        const { do_muot: _bo, ...conLai } = meta;
        return conLai;
    }
    let gon = dm;
    if (JSON.stringify(gon).length > DO_MUOT_TOI_DA) {
        const { truoc: _boTruoc, ...khongTruoc } = gon;
        gon = { ...khongTruoc, truoc_bo: true };
    }
    if (JSON.stringify(gon).length > DO_MUOT_TOI_DA) {
        const { do_muot: _bo, ...conLai } = meta;
        return conLai;
    }
    return { ...meta, do_muot: gon };
}

// Lần gửi 2 của kiosk mang thêm do_muot.them = { luu_ms, tai_nen_ms } (đo được sau lần gửi 1). Chỉ nhận số.
function themDoMuot(cu, moi) {
    const dm = cu?.do_muot;
    const them = moi?.do_muot?.them;
    if (!dm || typeof dm !== 'object' || dm.them || !them || typeof them !== 'object') return null;
    const so = (x) => (Number.isFinite(Number(x)) ? Math.max(0, Math.min(3600000, Math.round(Number(x)))) : null);
    return { ...cu, do_muot: { ...dm, them: { luu_ms: so(them.luu_ms), tai_nen_ms: so(them.tai_nen_ms) } } };
}

// Bản ghi doanh thu gửi bù (mất mạng...) mang giờ lúc khách chụp, kẻo doanh thu dồn hết vào ngày gửi. Chỉ nhận cho bản ghi
// gửi bù / in thêm, trong 30 ngày qua (bằng hạn giữ của kho ở booth) và không ở tương lai.
const lucChup = (body, now = Date.now()) => {
    const t = Number(body.chup_luc);
    const loai = body.meta_data?.gui_bu || body.meta_data?.loai === 'in_them';
    return loai && Number.isFinite(t) && t <= now && now - t < 31 * 24 * 3600 * 1000 ? t : now;
};

// Ảnh tải lên hỏng thì booth <= 0.0.45 gửi địa chỉ nội bộ của máy booth (blob:..., http://localhost...): khách mở album thấy
// ảnh vỡ, "Lưu tất cả" cũng hỏng theo. Bỏ địa chỉ đó nhưng GIỮ chỗ của ô để các ảnh sau không lệch vị trí.
const urlCongKhai = (v) => {
    const s = String(v || '');
    return /^https?:\/\//i.test(s) && !/^https?:\/\/(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/i.test(s) ? s : null;
};
const lamSachAnh = (p) => (p && typeof p === 'object'
    ? { ...p, url: urlCongKhai(p.url), video_url: urlCongKhai(p.video_url) }
    : urlCongKhai(p));
const coAnh = (p) => !!(p && (typeof p === 'object' ? p.url || p.video_url : p));
// Điền phần còn trống của MỘT ô. Ảnh và video độc lập: booth có thể gửi trước phần đã tải được rồi mới gửi bản đủ.
const dienO = (cu, moi) => {
    if (!coAnh(cu)) return coAnh(moi) ? moi : cu;
    if (typeof cu !== 'object' || !moi || typeof moi !== 'object') return cu;
    const them = {};
    if (!cu.url && moi.url) Object.assign(them, { url: moi.url, public_id: moi.public_id ?? null });
    if (!cu.video_url && moi.video_url) Object.assign(them, { video_url: moi.video_url, video_public_id: moi.video_public_id ?? null });
    return Object.keys(them).length ? { ...cu, ...them } : cu;
};

export function buildSession(body) {
    const uuid = String(body.session_id || body.uuid || '').trim();
    return {
        uuid,
        layout_id: body.layout_id || 'strip_4',
        composite_url: body.composite_url || null,
        composite_public_id: body.composite_public_id || null,
        photos: Array.isArray(body.photos) ? body.photos.slice(0, MAX_SESSION_PHOTOS).map(lamSachAnh) : [],
        payment_method: body.payment_method || 'cash',
        amount: Number(body.amount || 0),
        meta_data: gonDoMuot(body.meta_data || {}),
        status: 'active',
        created_at: new Date(lucChup(body)).toISOString(),
        expires_at: new Date(Date.now() + SESSION_MAX_AGE_MS).toISOString(),
    };
}

// Lưu lượt chụp từ kiosk (không đăng nhập — booth không có token). Kiosk gửi HAI lần cùng uuid
// (Edit.jsx): lần 1 có ảnh ghép để QR mở được ngay, lần 2 khi ảnh gốc tải xong ở nền.
// Lượt ĐÃ CÓ chỉ được điền phần còn trống (ảnh gốc, ảnh ghép) — KHÔNG đổi số tiền, phương thức, meta,
// ngày tạo/hết hạn. Trước 2026-10-06 mỗi POST ghi đè cả dòng: ai biết uuid (in trên QR của khách) là
// sửa được doanh thu + thay ảnh trong album; lần gửi thứ 2 của kiosk còn đặt lại created_at.
// Trả { row, created } hoặc { missingTable: true }.
const KHOA_TIEN_DU_PHONG = ['device_id', 'cash_inserted', 'payment_code', 'payment_code_applied', 'payment_code_value',
    'qr_paid', 'tien_thua', 'sepay_order_code', 'sepay_order_codes'];

async function saveSession(supabase, session, retry = true) {
    const { data: existing, error: findError } = await supabase
        .from('photo_sessions')
        .select('*')
        .eq('uuid', session.uuid)
        .maybeSingle();
    if (findError && isMissingTable(findError)) return { missingTable: true };
    if (findError) throw findError;

    if (existing) {
        // Lượt hết hạn: ảnh đã bị dọn, điền lại là tạo file không ai dọn nữa (cron bỏ qua dòng 'expired').
        // Lượt quá cửa sổ gửi: chỉ có thể là người cầm mã QR cũ thay ảnh vào album -> giữ nguyên.
        const createdMs = new Date(existing.created_at || 0).getTime();
        if (isSessionExpired(existing) || !(Date.now() - createdMs < SESSION_FILL_WINDOW_MS)) {
            return { row: existing, created: false };
        }
        const patch = {};
        const oldPhotos = Array.isArray(existing.photos) ? existing.photos : [];
        // Điền phần CÒN TRỐNG, kể cả từng ô (lần gửi trước có ảnh tải hỏng). Không bao giờ đổi ảnh đã có.
        if (!oldPhotos.length && session.photos.length) patch.photos = session.photos;
        else if (oldPhotos.length === session.photos.length) {
            const dien = oldPhotos.map((p, i) => dienO(p, session.photos[i]));
            if (dien.some((p, i) => p !== oldPhotos[i])) patch.photos = dien;
        }
        if (!existing.composite_url && session.composite_url) {
            patch.composite_url = session.composite_url;
            patch.composite_public_id = session.composite_public_id;
        }
        const metaThem = themDoMuot(existing.meta_data, session.meta_data);
        if (metaThem) patch.meta_data = metaThem;
        // Dòng hiện có là bản ghi DỰ PHÒNG (gui_bu: cất lúc trả tiền) và lần này là bản ĐẦY ĐỦ từ màn in: nhận khung, vị trí ảnh,
        // số tờ... (trước đây album của lượt có trang tải lại giữa chừng mất phần video trong khung). Khoản tiền giữ theo bản dự
        // phòng; số tiền / phương thức không bao giờ đổi. Một lần duy nhất (sau đó hết gui_bu).
        const metaCu = existing.meta_data && typeof existing.meta_data === 'object' ? existing.meta_data : {};
        const metaMoi = session.meta_data && typeof session.meta_data === 'object' ? session.meta_data : {};
        if (metaCu.gui_bu && !metaMoi.gui_bu) {
            const tien = {};
            KHOA_TIEN_DU_PHONG.forEach((k) => { if (metaCu[k] !== undefined && metaCu[k] !== null) tien[k] = metaCu[k]; });
            const { gui_bu: _bo, ...conLai } = { ...metaCu, ...metaMoi, ...tien };
            patch.meta_data = conLai;
        }
        if (!Object.keys(patch).length) return { row: existing, created: false };
        const { data, error } = await supabase
            .from('photo_sessions')
            .update(patch)
            .eq('id', existing.id)
            .select()
            .single();
        if (error) throw error;
        return { row: data, created: false };
    }

    const { data, error } = await supabase
        .from('photo_sessions')
        .insert(session)
        .select()
        .single();
    // Hai POST cùng uuid tới cùng lúc: dòng vừa được tạo bởi POST kia -> đi nhánh "đã có".
    if (error && error.code === '23505' && retry) return saveSession(supabase, session, false);
    if (error && isMissingTable(error)) return { missingTable: true };
    if (error) throw error;
    return { row: data, created: true };
}

// public_id do kiosk gửi lên (POST không đăng nhập) -> trước 2026-10-08 ai cũng ghi được
// 'tomato/config/app.json' hay 'r2:releases/...' vào một lượt rồi chờ lượt hết hạn để cron XOÁ HỘ.
// Chỉ xoá file nằm trong thư mục ảnh khách. 'photobooth/' = backend booth cũ upload thẳng Supabase.
// Không có 'sessions/' (JSON lượt của người khác) và 'cloud/' (không còn code nào ghi; file cũ ở đó cron
// vẫn dọn theo tuổi ở bước quét mồ côi).
const SUPABASE_SESSION_PREFIXES = ['booth/', 'mobile/', 'photobooth/'];
const R2_SESSION_PREFIXES = ['booth/'];

function isSessionStoragePath(path, prefixes) {
    const value = String(path || '');
    if (!value || value.startsWith('/') || value.includes('..') || value.includes('\\')) return false;
    return prefixes.some((prefix) => value.startsWith(prefix));
}

function parseStoragePublicId(publicId) {
    const value = String(publicId || '').trim();
    // Ảnh mới trên R2 có public_id dạng 'r2:booth/...' -> xử lý riêng, KHÔNG gộp vào path Supabase.
    if (value.startsWith('r2:')) return null;
    const slashIndex = value.indexOf('/');
    if (slashIndex <= 0) return null;
    const path = value.slice(slashIndex + 1);
    if (!isSessionStoragePath(path, SUPABASE_SESSION_PREFIXES)) return null;
    return {
        bucket: value.slice(0, slashIndex),
        path,
    };
}

// Thu các KEY R2 từ public_id 'r2:booth/...' (ảnh mới). Ảnh cũ (Supabase) không có prefix -> bỏ qua.
export function collectSessionR2Keys(session) {
    const keys = new Set();
    const add = (pid) => {
        const v = String(pid || '');
        if (v.startsWith('r2:') && isSessionStoragePath(v.slice(3), R2_SESSION_PREFIXES)) keys.add(v.slice(3));
    };
    add(session.composite_public_id);
    add(session.gif_public_id);
    (Array.isArray(session.photos) ? session.photos : []).forEach((p) => { add(p?.public_id); add(p?.video_public_id); });
    const meta = session.meta_data || {};
    add(meta.composite_public_id);
    add(meta.video_public_id);
    return Array.from(keys);
}

// Song song có giới hạn: cron xử lý tới 200 lượt x ~10 file; xoá tuần tự (~0,1-0,2 s/file) vượt giới hạn
// thời gian của function -> lần chạy bị cắt giữa chừng.
export async function removeR2Keys(keys, concurrency = 16) {
    const hong = new Set();
    let next = 0;
    const worker = async () => {
        while (next < keys.length) {
            const key = keys[next];
            next += 1;
            try { await deleteR2Object(key); } catch (e) {
                hong.add(key);
                console.error('Xoa anh R2 loi:', key, e?.message || e);
            }
        }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, keys.length) }, worker));
    return { deleted: keys.length - hong.size, hong };
}

function collectSessionStoragePaths(session) {
    const paths = new Set();
    const addPublicId = (publicId) => {
        const parsed = parseStoragePublicId(publicId);
        if (parsed?.path) paths.add(parsed.path);
    };

    addPublicId(session.composite_public_id);
    addPublicId(session.gif_public_id);

    const photos = Array.isArray(session.photos) ? session.photos : [];
    photos.forEach((photo) => {
        addPublicId(photo?.public_id);
        addPublicId(photo?.video_public_id);
    });

    const meta = session.meta_data || {};
    addPublicId(meta.composite_public_id);
    addPublicId(meta.video_public_id);

    return Array.from(paths);
}

async function listFilesRecursive(supabase, bucket, prefix) {
    const result = [];
    const { data, error } = await supabase.storage.from(bucket).list(prefix, { limit: 1000 });
    if (error) return result;

    const items = Array.isArray(data) ? data : [];
    for (const item of items) {
        const path = `${prefix}/${item.name}`;
        if (item.id) {
            result.push({ ...item, path });
        } else {
            result.push(...await listFilesRecursive(supabase, bucket, path));
        }
    }
    return result;
}

async function removeStoragePaths(supabase, bucket, paths) {
    const uniquePaths = Array.from(new Set(paths.filter(Boolean)));
    let deleted = 0;

    for (let i = 0; i < uniquePaths.length; i += 100) {
        const batch = uniquePaths.slice(i, i + 100);
        const { error } = await supabase.storage.from(bucket).remove(batch);
        if (!error) deleted += batch.length;
    }

    return deleted;
}

// XOÁ-KHI-TRUY-CẬP: khi mở 1 album đã HẾT HẠN, xoá ngay ảnh của nó khỏi storage + đánh dấu
// 'expired' (không chờ cron 3h sáng). Best-effort: mọi lỗi đều nuốt để KHÔNG làm hỏng response.
async function purgeExpiredSession(supabase, row) {
    try {
        const bucket = await resolveBucket(supabase);
        const paths = collectSessionStoragePaths(row);
        if (SESSION_ID_RE.test(String(row.uuid || ''))) paths.push(`sessions/${row.uuid}.json`);
        if (paths.length) await removeStoragePaths(supabase, bucket, paths);
    } catch { /* bỏ qua lỗi xoá storage */ }
    try {
        const r2Keys = collectSessionR2Keys(row); // ảnh mới trên R2
        // Xoá hỏng thì CHƯA đánh dấu 'expired' (album vẫn khoá theo giờ): cron lần sau xoá lại. Đánh dấu rồi là không ai dọn
        // nữa, ảnh khách nằm công khai mãi.
        if (r2Keys.length && (await removeR2Keys(r2Keys)).hong.size) return;
    } catch { return; }
    try {
        if (row.status !== 'expired' && row.id != null) {
            await supabase.from('photo_sessions').update({ status: 'expired' }).eq('id', row.id);
        }
    } catch { /* bỏ qua lỗi cập nhật DB */ }
}

// Ảnh trên R2 không lượt nào trỏ tới: khách bỏ ngang lúc đang tải, album lưu hỏng... Cron chỉ biết ảnh qua bảng photo_sessions nên
// trước đây chúng nằm lại mãi (ảnh mặt khách, địa chỉ công khai). Khoá có sẵn ngày tải lên; album chỉ sống 48 giờ nên quá 3 ngày
// là chắc chắn không còn ai dùng.
const R2_MO_COI_MS = 3 * 24 * 60 * 60 * 1000;
const ngayCuaKhoa = (khoa) => /^booth\/(\d{4}-\d{2}-\d{2})\//.exec(khoa)?.[1] || '';
export async function quetR2MoCoi(now, hanChot) {
    const moc = new Date(now - R2_MO_COI_MS).toISOString().slice(0, 10);
    let daXoa = 0;
    let sau = '';
    while (Date.now() < hanChot) {
        const khoa = await listR2Keys('booth/', sau); // theo thứ tự tên = ngày cũ nhất trước
        const cu = khoa.filter((k) => { const n = ngayCuaKhoa(k); return n && n < moc; });
        for (let i = 0; i < cu.length; i += 200) {
            if (Date.now() >= hanChot) return daXoa; // đêm sau làm tiếp
            daXoa += (await removeR2Keys(cu.slice(i, i + 200))).deleted;
        }
        const cuoi = khoa[khoa.length - 1];
        if (khoa.length < 1000 || ngayCuaKhoa(cuoi) >= moc) break;
        sau = cuoi;
    }
    return daXoa;
}

async function cleanupExpiredCloud(req, res, supabase) {
    const secret = process.env.CLEANUP_SECRET;
    // Vercel Cron tự gửi header "Authorization: Bearer <CRON_SECRET>" -> chấp nhận cả hai, nếu không
    // cron sẽ bị 401 và KHÔNG BAO GIỜ dọn (album quá hạn tồn mãi). Đặt CRON_SECRET trên Vercel để đóng
    // luôn kẽ hở gọi công khai.
    const cronSecret = process.env.CRON_SECRET;
    const auth = String(req.headers.authorization || '');
    const okCleanup = secret && (auth === `Bearer ${secret}` || req.query.secret === secret);
    const okCron = cronSecret && auth === `Bearer ${cronSecret}`;
    if ((secret || cronSecret) && !okCleanup && !okCron) {
        return json(res, 401, { error: 'Unauthorized cleanup request' });
    }

    const bucket = await resolveBucket(supabase);
    const now = Date.now();
    const maxAgeMs = SESSION_MAX_AGE_MS;
    const cutoffIso = new Date(now - maxAgeMs).toISOString();
    const SESSION_BATCH = 200; // giới hạn mỗi lần để function luôn chạy xong (tránh timeout)

    let expiredSessionRows = 0;
    let deletedMobileRows = 0;
    let deletedStorageObjects = 0;

    // 1) Lấy các session HẾT HẠN nhưng CHƯA được đánh dấu, ưu tiên cũ nhất trước để
    //    cuốn chiếu backlog. Loại bỏ status='expired' để mỗi lần chạy đều tiến tới
    //    (nếu không sẽ chọn lại đúng các row cũ và không bao giờ hết).
    // select('*') có chủ đích: collectSessionStoragePaths đọc nhiều field (kể cả
    // gif_public_id không có trong schema -> chỉ undefined, vô hại). Nếu liệt kê
    // tên cột không tồn tại, PostgREST sẽ lỗi và hỏng cả truy vấn.
    const { data: sessions, error: sessionError } = await supabase
        .from('photo_sessions')
        .select('*')
        .neq('status', 'expired')
        .or(`expires_at.lt.${new Date(now).toISOString()},created_at.lt.${cutoffIso}`)
        .order('created_at', { ascending: true })
        .limit(SESSION_BATCH);

    if (sessionError && !isMissingTable(sessionError)) throw sessionError;

    if (!sessionError && Array.isArray(sessions) && sessions.length > 0) {
        // 2) Từng nhóm nhỏ: xoá ảnh của nhóm rồi đánh dấu 'expired' ngay. Function bị cắt giữa chừng (hạn 60 s của Vercel) thì
        //    các nhóm trước đã xong hẳn, lần sau làm tiếp; gom cả 200 lượt rồi mới đánh dấu thì bị cắt là lần nào cũng làm lại từ
        //    đầu, không bao giờ xong. GIỮ row để báo cáo doanh thu không mất lịch sử.
        //    Đánh dấu SAU khi xoá: trước 2026-12-18 đánh dấu trước, R2 lỗi một lần là ảnh khách nằm công khai mãi (ảnh trên
        //    Supabase xoá hỏng thì còn bước quét mồ côi (5) dọn nốt, R2 không có bước đó). Lượt còn ảnh R2 xoá hỏng để lại cho
        //    lần chạy sau; quá 14 ngày vẫn hỏng thì thôi, kẻo chúng chiếm hết phần mỗi lần chạy.
        const boQua = now - 14 * 24 * 60 * 60 * 1000;
        for (let i = 0; i < sessions.length && Date.now() - now < CLEANUP_SESSION_MS; i += CLEANUP_CHUNK) {
            const nhom = sessions.slice(i, i + CLEANUP_CHUNK);
            const paths = new Set();
            const r2Keys = new Set();
            nhom.forEach((session) => {
                collectSessionStoragePaths(session).forEach((path) => paths.add(path));
                if (SESSION_ID_RE.test(String(session.uuid || ''))) paths.add(`sessions/${session.uuid}.json`);
                collectSessionR2Keys(session).forEach((k) => r2Keys.add(k));
            });
            const [xoaSupabase, r2] = await Promise.all([
                removeStoragePaths(supabase, bucket, Array.from(paths)),
                removeR2Keys(Array.from(r2Keys)),
            ]);
            deletedStorageObjects += xoaSupabase + r2.deleted;
            const ids = nhom
                .filter((s) => new Date(s.created_at || 0).getTime() < boQua || !collectSessionR2Keys(s).some((k) => r2.hong.has(k)))
                .map((item) => item.id).filter(Boolean);
            if (!ids.length) continue;
            const { error } = await supabase
                .from('photo_sessions')
                .update({ status: 'expired' })
                .in('id', ids);
            if (!error) expiredSessionRows += ids.length;
        }
    }

    // 4) Dọn mobile_uploads cũ: xóa row staging + ảnh tương ứng.
    const { data: mobileRows, error: mobileError } = await supabase
        .from('mobile_uploads')
        .select('id, public_id')
        .lt('created_at', cutoffIso)
        .limit(1000);

    if (mobileError && !isMissingTable(mobileError)) throw mobileError;

    if (!mobileError && Array.isArray(mobileRows) && mobileRows.length > 0) {
        const mobilePaths = new Set();
        mobileRows.forEach((row) => {
            const parsed = parseStoragePublicId(row.public_id);
            if (parsed?.path) mobilePaths.add(parsed.path);
        });

        const ids = mobileRows.map((row) => row.id).filter(Boolean);
        const { error } = await supabase.from('mobile_uploads').delete().in('id', ids);
        if (!error) deletedMobileRows = ids.length;
        deletedStorageObjects += await removeStoragePaths(supabase, bucket, Array.from(mobilePaths));
    }

    // 5) Quét file mồ côi theo thời gian tạo (chỉ list, KHÔNG tải từng file) — dọn nốt
    //    ảnh của các row đã 'expired' từ trước (backlog) hoặc file không còn row tham chiếu.
    //    Xóa ngay sau mỗi prefix để giữ tiến độ nếu hết thời gian ở giữa.
    for (const prefix of ['booth', 'cloud', 'mobile', 'sessions']) {
        const files = await listFilesRecursive(supabase, bucket, prefix);
        const oldPaths = files
            .filter((file) => {
                const t = new Date(file.created_at || file.updated_at || 0).getTime();
                return t && t < now - maxAgeMs;
            })
            .map((file) => file.path);
        deletedStorageObjects += await removeStoragePaths(supabase, bucket, oldPaths);
    }

    let deletedR2Orphans = 0;
    if (isR2Configured()) {
        // Function bị cắt ở 60 s.
        try { deletedR2Orphans = await quetR2MoCoi(now, now + 50 * 1000); } catch (e) { console.error('Quet anh mo coi tren R2 loi:', e?.message || e); }
    }

    const moreLikely = Array.isArray(sessions) && (sessions.length === SESSION_BATCH || expiredSessionRows < sessions.length);

    return json(res, 200, {
        success: true,
        bucket,
        cutoff: cutoffIso,
        expiredSessionRows,
        deletedMobileRows,
        deletedStorageObjects,
        deletedR2Orphans,
        moreLikely, // true => còn backlog, nên gọi cleanup lại
    });
}

async function saveSessionToStorage(supabase, session) {
    const bucket = await resolveBucket(supabase);
    const objectPath = `sessions/${session.uuid}.json`;
    const payload = Buffer.from(JSON.stringify(session), 'utf8');

    const { error } = await supabase.storage
        .from(bucket)
        .upload(objectPath, payload, {
            contentType: 'application/json',
            upsert: true,
        });

    if (error) throw error;
    return session;
}

async function getSessionFromStorage(supabase, sessionId) {
    const bucket = await resolveBucket(supabase);
    const { data, error } = await supabase.storage
        .from(bucket)
        .download(`sessions/${sessionId}.json`);

    if (error) return null;
    const text = await data.text();
    return JSON.parse(text);
}

export default async function handler(req, res) {
    if (handleOptions(req, res)) return;

    try {
        const supabase = getSupabaseAdmin();

        if (req.query.action === 'cleanup') {
            if (req.method !== 'GET' && req.method !== 'POST') return methodNotAllowed(res);
            return await cleanupExpiredCloud(req, res, supabase);
        }

        if (req.method === 'GET') {
            const sessionId = String(req.query.id || req.query.uuid || '').trim();

            if (sessionId) {
                if (!SESSION_ID_RE.test(sessionId)) return json(res, 404, { error: 'Session not found' });
                const { data, error } = await supabase
                    .from('photo_sessions')
                    .select('*')
                    .eq('uuid', sessionId)
                    .maybeSingle();

                if (error && isMissingTable(error)) {
                    const storageSession = await getSessionFromStorage(supabase, sessionId);
                    if (!storageSession) return json(res, 404, { error: 'Session not found' });
                    if (storageSession.status !== 'expired' && isSessionExpired(storageSession)) {
                        await purgeExpiredSession(supabase, storageSession);
                    }
                    return json(res, 200, albumSession(storageSession));
                }

                if (error) throw error;
                if (!data) return json(res, 404, { error: 'Session not found' });
                // Đã HẾT HẠN mà chưa dọn -> xoá ảnh + đánh dấu 'expired' NGAY (không chờ cron 3h sáng).
                // Chỉ chạy lần đầu phát hiện (status chưa 'expired'); lần sau bỏ qua để không lặp việc.
                if (data.status !== 'expired' && isSessionExpired(data)) {
                    await purgeExpiredSession(supabase, data);
                }
                return json(res, 200, albumSession(data));
            }

            // DANH SÁCH lượt chụp (kèm mã album của khách) chỉ cho admin. Album từng khách (?id=) vẫn
            // công khai ở trên — khách mở bằng mã trong QR.
            if (!(await requireActiveAdmin(req, res, supabase))) return undefined;

            const { data, error } = await supabase
                .from('photo_sessions')
                .select('*')
                .order('created_at', { ascending: false })
                .limit(100);

            if (error && isMissingTable(error)) return json(res, 200, []);
            if (error) throw error;
            return json(res, 200, (data || []).map(normalizeSession));
        }

        if (req.method === 'POST') {
            const body = req.body || {};
            const session = buildSession(body);
            if (!session.uuid) return json(res, 400, { error: 'Missing session_id' });
            if (!SESSION_ID_RE.test(session.uuid)) return json(res, 400, { error: 'Invalid session_id' });
            if (!Number.isFinite(session.amount) || session.amount < 0 || session.amount > MAX_SESSION_AMOUNT) {
                return json(res, 400, { error: 'Invalid amount' });
            }

            const saved = await saveSession(supabase, session);
            if (saved.missingTable) {
                const storageSession = await saveSessionToStorage(supabase, session);
                return json(res, 201, albumSession(storageSession));
            }
            return json(res, saved.created ? 201 : 200, albumSession(saved.row));
        }

        return methodNotAllowed(res);
    } catch (error) {
        console.error('Sessions API failed:', error);
        return json(res, 500, { error: error.message || 'Sessions API failed' });
    }
}
