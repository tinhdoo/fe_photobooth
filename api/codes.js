import { getSupabaseAdmin, handleOptions, json, methodNotAllowed } from '../lib/supabase.js';
import {
    requireAuth, requireActiveAdmin, checkAccount, hashPassword, verifyPassword, signToken, REMEMBER_TTL_SECONDS,
} from '../lib/auth.js';
import { clientIp, docLuot, giayKhoa, chotLuot, cleanupRateLimits } from '../lib/rateLimit.js';
import { randomInt } from 'node:crypto';
import { docHet } from '../lib/docHet.js';
import { congDau, doiDiem, truDauKhiDungMa, nvXem, nvSuaDau, nvPin, adminTongQuan } from '../lib/tichDiem.js';

// Trang Mã thanh toán, tên nhân viên lấy mã ở trang Doanh thu và file Excel đều đọc mã cũ -> giữ 1 năm. (Tới 01/2027 là 15 ngày,
// nhưng chưa từng chạy vì Vercel chưa có CRON_SECRET; để nguyên thì đặt khoá đó là mất lịch sử mã.)
const PAYMENT_CODE_RETENTION_DAYS = 365;

function randomPaymentCode() {
    const alphabet = '0123456789';
    let code = '';
    for (let i = 0; i < 6; i += 1) {
        code += alphabet[Math.floor(Math.random() * alphabet.length)];
    }
    return code;
}

const MAX_PER_BATCH = 100;
const MAX_TOTAL = 500;

async function insertOneCode(supabase, value, expiresAt, createdBy) {
    let lastError = null;
    for (let attempt = 0; attempt < 10; attempt += 1) {
        const code = randomPaymentCode();
        const { data, error } = await supabase
            .from('payment_codes')
            .insert({ code, value, expires_at: expiresAt, is_used: false, created_by: createdBy || null })
            .select()
            .single();

        if (!error) return data;

        lastError = error;
        if (error.code !== '23505') break; // chỉ retry khi trùng mã (unique violation)
    }
    throw lastError || new Error('Cannot create payment code');
}

async function generateCodes(req, res, supabase) {
    // CHỈ admin được tạo mã (mã = tiền). Chặn nhân viên / người lạ tự mint mã.
    const admin = await requireActiveAdmin(req, res, supabase);
    if (!admin) return undefined;
    const expiresAt = req.body?.expires_at || null;
    const createdBy = admin.u;

    // Hỗ trợ 2 dạng payload:
    //  - Nhiều mệnh giá: { batches: [{ value, quantity }, ...] }
    //  - Một mệnh giá (cũ):  { value, quantity }
    let batches = [];
    if (Array.isArray(req.body?.batches)) {
        batches = req.body.batches.map((b) => ({
            value: Number(b?.value || 0),
            quantity: Math.min(Math.max(Number(b?.quantity || 1), 1), MAX_PER_BATCH),
        }));
    } else {
        batches = [{
            value: Number(req.body?.value || 0),
            quantity: Math.min(Math.max(Number(req.body?.quantity || 1), 1), MAX_PER_BATCH),
        }];
    }

    batches = batches.filter((b) => Number.isFinite(b.value) && b.value > 0 && b.quantity > 0);
    if (batches.length === 0) {
        return json(res, 400, { error: 'Invalid code value' });
    }

    const total = batches.reduce((sum, b) => sum + b.quantity, 0);
    if (total > MAX_TOTAL) {
        return json(res, 400, { error: `Tổng số mã vượt quá giới hạn ${MAX_TOTAL}.` });
    }

    const created = [];
    for (const batch of batches) {
        for (let i = 0; i < batch.quantity; i += 1) {
            created.push(await insertOneCode(supabase, batch.value, expiresAt, createdBy));
        }
    }

    return json(res, 201, created);
}

// Kiosk kiểm mã KHÔNG đăng nhập (booth không có token) -> giới hạn số lần nhập mã KHÔNG TỒN TẠI theo IP.
// Trước 2026-10-06 không giới hạn: mã 6 số, vài trăm mã trong kho -> trung bình vài nghìn lần thử là trúng
// một mã còn hạn. Các booth cùng cửa hàng chung một IP -> ngưỡng đủ rộng cho khách gõ nhầm.
const CODE_FAIL_LIMIT = 15;
// Đếm theo TỪNG PHÒNG (device_id booth gửi kèm, từ 0.0.46): một phòng nghịch bàn phím 15 mã sai thì chỉ phòng đó bị khoá, trước đây
// cả 3 phòng chung IP của quán cùng không dùng được mã đúng. Trần theo IP chặn kẻ dò mã đổi device_id.
const CODE_FAIL_LIMIT_IP = 45;
const CODE_FAIL_WINDOW_MS = 15 * 60 * 1000;

async function validateCode(req, res, supabase) {
    const code = String(req.body?.code || '').trim().toUpperCase();
    if (!code) {
        return json(res, 400, { valid: false, message: 'Vui lòng nhập mã thanh toán.' });
    }

    const ip = clientIp(req);
    const phong = String(req.body?.device_id || '').replace(/[^\w-]/g, '').slice(0, 64);
    const khoaDem = [[`code:${ip}${phong ? `:${phong}` : ''}`, CODE_FAIL_LIMIT], [`code-ip:${ip}`, CODE_FAIL_LIMIT_IP]];
    const [docs, { data, error }] = await Promise.all([
        Promise.all(khoaDem.map(([k]) => docLuot(supabase, k))),
        supabase.from('payment_codes').select('*').eq('code', code).maybeSingle(),
    ]);
    if (error) throw error;
    // Đang bị khoá thì từ chối luôn, không cộng thêm vào bộ đếm nào.
    let khoa = Math.max(...khoaDem.map(([k, han], i) => giayKhoa(docs[i], k, han)));
    // Chỉ mã KHÔNG TỒN TẠI mới tính là lần sai.
    if (!khoa) khoa = Math.max(...await Promise.all(khoaDem.map(([k, han], i) => chotLuot(supabase, k, han, CODE_FAIL_WINDOW_MS, !data, docs[i]))));
    if (khoa > 0) {
        return json(res, 429, {
            valid: false,
            message: `Nhập sai mã quá nhiều lần. Vui lòng thử lại sau ${Math.ceil(khoa / 60)} phút.`,
        });
    }

    if (!data) return json(res, 404, { valid: false, message: 'Mã thanh toán không tồn tại.' });
    if (data.is_used) return json(res, 400, { valid: false, message: 'Mã thanh toán đã được sử dụng.' });
    if (data.expires_at && new Date(data.expires_at).getTime() < Date.now()) {
        return json(res, 400, { valid: false, message: 'Mã thanh toán đã hết hạn.' });
    }

    return json(res, 200, {
        valid: true,
        id: data.id,
        code: data.code,
        value: Number(data.value || 0),
        expires_at: data.expires_at,
    });
}

async function markCodeUsed(req, res, supabase) {
    const id = String(req.body?.id || req.query?.id || '').trim();
    // Phiên booth đã dùng mã (để biết "mã dùng cho lượt nào"). Không bắt buộc.
    const sessionId = String(req.body?.session_id || req.body?.sessionId || '').trim() || null;
    if (!id) return json(res, 400, { success: false, message: 'Thiếu ID mã thanh toán.' });

    const { data: current, error: fetchError } = await supabase
        .from('payment_codes')
        .select('*')
        .eq('id', id)
        .maybeSingle();

    if (fetchError) throw fetchError;
    if (!current) return json(res, 404, { success: false, message: 'Mã thanh toán không tồn tại.' });
    // Gửi lại của CHÍNH lượt đã dùng mã (kiosk 0.0.22 gửi session_id = mã lượt riêng): lần trước đã
    // dùng thành công nhưng mất phản hồi (mạng chập chờn) -> báo thành công, không bắt khách kẹt ở lỗi
    // "đã được sử dụng" mãi (khách có thể đã nhét tiền mặt phần còn lại).
    if (current.is_used && sessionId && current.used_session_id === sessionId) {
        return json(res, 200, { success: true, code: current });
    }
    if (current.is_used) return json(res, 400, { success: false, message: 'Mã thanh toán đã được sử dụng.' });
    if (current.expires_at && new Date(current.expires_at).getTime() < Date.now()) {
        return json(res, 400, { success: false, message: 'Mã thanh toán đã hết hạn.' });
    }

    // Chỉ đối chiếu các đơn thuộc đúng lượt. Không nhận yêu cầu hoàn mã từ kiosk.
    const due = Number(req.body?.due);
    const checkQr = sessionId && req.body?.check_qr && Number.isSafeInteger(due) && due > 0;
    const covered = async () => {
        if (!checkQr) return null;
        const { data: rows, error: err } = await supabase.from('payments')
            .select('code,amount,received:raw_payload->transfer->transferAmount')
            .eq('session_id', sessionId).eq('status', 'paid');
        if (err) throw err;
        const paid = rows.map(row => ({ code: row.code, received: Number(row.received) || Number(row.amount) }));
        return paid.reduce((n, row) => n + row.received, 0) >= due ? paid : null;
    };
    const alreadyPaid = await covered();
    if (alreadyPaid) return json(res, 200, { success: true, paidInstead: alreadyPaid });

    const { data, error } = await supabase
        .from('payment_codes')
        .update({ is_used: true, used_at: new Date().toISOString(), used_session_id: sessionId })
        .eq('id', id)
        .eq('is_used', false)
        .select()
        .maybeSingle();

    if (error) throw error;
    // 0 dòng khớp = một lượt khác vừa dùng trước (race) -> trả 400 rõ ràng, KHÔNG để 500.
    if (!data) return json(res, 400, { success: false, message: 'Mã thanh toán đã được sử dụng.' });
    // Chỉ trả lại mã vừa lấy trong request này, trước khi trừ dấu.
    const late = await covered().catch(() => null);
    if (late) {
        const released = await supabase.from('payment_codes')
            .update({ is_used: false, used_at: null, used_session_id: null })
            .eq('id', id).eq('is_used', true).eq('used_session_id', sessionId)
            .eq('used_at', data.used_at).select('id').maybeSingle();
        if (released.data) return json(res, 200, { success: true, paidInstead: late });
    }
    // Mã voucher tích điểm SĐT: dùng xong thì thẻ của khách về 0 (dấu chỉ trừ khi mã thật sự được dùng). Thẻ không còn đủ
    // dấu = máy khác vừa dùng voucher của CÙNG thẻ: huỷ mã này, khách trả cách khác (trước đây một thẻ ra hai voucher).
    if (data.loyalty_phone && (await truDauKhiDungMa(supabase, data, sessionId)) === 'thieu_dau') {
        const { error: huyLoi } = await supabase.from('payment_codes')
            .update({ is_used: false, used_at: null, used_session_id: null, expires_at: new Date().toISOString() })
            .eq('id', id).eq('is_used', true).eq('used_at', data.used_at);
        if (huyLoi) console.error('[tich_diem] khong huy duoc ma thua', id, huyLoi);
        return json(res, 400, { success: false, message: 'Thẻ tích điểm này vừa được dùng ở máy khác, voucher không còn hiệu lực.' });
    }
    return json(res, 200, { success: true, code: data });
}

// Xác thực + đảm bảo tài khoản còn tồn tại và CHƯA bị khóa (kiểm tra trực tiếp DB, không tin mỗi
// token) -> khóa / xoá tài khoản có hiệu lực NGAY. Quyền (admin/staff) trả về lấy theo DB.
async function requireActiveUser(req, res, supabase) {
    const claims = requireAuth(req);
    if (!claims) {
        json(res, 401, { success: false, message: 'Chưa đăng nhập hoặc phiên đã hết hạn.' });
        return null;
    }
    const account = await checkAccount(supabase, claims);
    if (!account.claims) {
        json(res, account.status, { success: false, message: account.message });
        return null;
    }
    return account.claims;
}

// Số lượng mã còn trong kho theo mệnh giá — CHỈ trả count, KHÔNG lộ chuỗi mã.
// Nhân viên dùng để chọn mệnh giá khi "Lấy mã" mà không nhìn thấy mã nào.
async function getStock(req, res, supabase) {
    const claims = await requireActiveUser(req, res, supabase);
    if (!claims) return undefined; // chưa đăng nhập hoặc bị khóa

    const data = await docHet((from, to) => supabase
        .from('payment_codes')
        .select('value, expires_at')   // KHÔNG select 'code'
        .eq('is_used', false)
        .is('claimed_by', null)
        .order('id', { ascending: true })
        .range(from, to));

    const now = Date.now();
    const map = {};
    (data || []).forEach((r) => {
        if (!r.expires_at || new Date(r.expires_at).getTime() > now) {
            map[r.value] = (map[r.value] || 0) + 1;
        }
    });
    const denoms = Object.entries(map)
        .map(([v, n]) => ({ value: Number(v), count: n }))
        .sort((a, b) => a.value - b.value);
    return json(res, 200, denoms);
}

// Nhân viên "lấy" 1 mã từ kho để đưa khách -> ghi claimed_by = nhân viên đó.
// Đây là điểm truy vết "nhân viên nào dùng mã" (vì mã do admin tạo hàng loạt).
async function claimCode(req, res, supabase) {
    const claims = await requireActiveUser(req, res, supabase);
    if (!claims) return undefined; // đã gửi 401/403 (chưa đăng nhập hoặc bị khóa)

    const value = Number(req.body?.value || 0);
    const nowIso = new Date().toISOString();

    // Lấy vài ứng viên chưa dùng / chưa ai lấy / chưa hết hạn (ưu tiên tạo trước). Lọc hạn NGAY trong truy vấn: lọc sau khi đã
    // lấy 10 mã cũ nhất thì 10 mã hết hạn nằm đầu là báo "Hết mã" dù kho còn.
    let query = supabase
        .from('payment_codes')
        .select('*')
        .eq('is_used', false)
        .is('claimed_by', null)
        .or(`expires_at.is.null,expires_at.gt.${nowIso}`)
        .order('created_at', { ascending: true })
        .limit(10);
    if (value > 0) query = query.eq('value', value);

    const { data: candidates, error } = await query;
    if (error) throw error;

    const fresh = (candidates || []).filter(c => !c.expires_at || new Date(c.expires_at).getTime() > Date.now());

    // Compare-and-swap: chỉ nhận mã nếu vẫn còn trống (tránh 2 nhân viên lấy trúng 1 mã).
    for (const cand of fresh) {
        const { data: updated, error: uErr } = await supabase
            .from('payment_codes')
            .update({ claimed_by: claims.u, claimed_at: nowIso })
            .eq('id', cand.id)
            .eq('is_used', false)
            .is('claimed_by', null)
            .select()
            .maybeSingle();
        if (uErr) continue;
        if (updated) return json(res, 200, { success: true, code: updated });
    }

    return json(res, 404, {
        success: false,
        message: value > 0 ? 'Hết mã mệnh giá này trong kho.' : 'Kho mã đã hết.',
    });
}

// Gắn phiên booth (album) đã dùng mã — booth gọi ở bước Edit khi sessionId (UUID album) ra đời.
// Không cần token (máy booth không đăng nhập). Ghi đè used_session_id (giá trị null đặt ở bước
// Payment) bằng UUID album thật.
async function setCodeSession(req, res, supabase) {
    const id = String(req.body?.id || '').trim();
    const sessionId = String(req.body?.session_id || req.body?.sessionId || '').trim();
    if (!id || !sessionId) return json(res, 400, { success: false, message: 'Thiếu id hoặc session_id.' });

    const { data, error } = await supabase
        .from('payment_codes')
        .update({ used_session_id: sessionId })
        .eq('id', id)
        .select()
        .maybeSingle();

    if (error) throw error;
    if (!data) return json(res, 404, { success: false, message: 'Mã thanh toán không tồn tại.' });
    return json(res, 200, { success: true, code: data });
}

// Ghi chú "mã dùng làm gì" — nhân viên tự điền, sửa được bất cứ lúc nào (kể cả sau khi dùng).
// QUYỀN: admin sửa mọi mã; nhân viên CHỈ sửa được mã do CHÍNH MÌNH lấy (claimed_by === mình).
async function setCodeNote(req, res, supabase) {
    const claims = await requireActiveUser(req, res, supabase);
    if (!claims) return undefined; // chưa đăng nhập hoặc bị khóa

    const id = String(req.body?.id || '').trim();
    if (!id) return json(res, 400, { success: false, message: 'Thiếu ID mã thanh toán.' });
    const note = String(req.body?.note ?? '').slice(0, 500);

    // Kiểm tra quyền: lấy claimed_by của mã.
    const { data: current, error: fetchError } = await supabase
        .from('payment_codes')
        .select('claimed_by')
        .eq('id', id)
        .maybeSingle();
    if (fetchError) throw fetchError;
    if (!current) return json(res, 404, { success: false, message: 'Mã thanh toán không tồn tại.' });
    if (claims.r !== 'admin' && current.claimed_by !== claims.u) {
        return json(res, 403, { success: false, message: 'Bạn chỉ được ghi chú mã do mình lấy.' });
    }

    const { data, error } = await supabase
        .from('payment_codes')
        .update({ note })
        .eq('id', id)
        .select()
        .single();

    if (error) throw error;
    return json(res, 200, { success: true, code: data });
}

async function cleanupPaymentCodes(req, res, supabase) {
    const secret = process.env.CLEANUP_SECRET;
    // Vercel Cron tự gửi "Authorization: Bearer <CRON_SECRET>" -> chấp nhận cả hai (nếu không cron bị
    // 401 và không bao giờ dọn). Đặt CRON_SECRET trên Vercel để đóng kẽ hở gọi công khai.
    const cronSecret = process.env.CRON_SECRET;
    const auth = String(req.headers.authorization || '');
    const okCleanup = secret && (auth === `Bearer ${secret}` || req.query.secret === secret);
    const okCron = cronSecret && auth === `Bearer ${cronSecret}`;
    // FAIL-CLOSED: cleanup là thao tác XÓA -> phải có secret hợp lệ. Nếu chưa cấu hình
    // CLEANUP_SECRET/CRON_SECRET thì chặn luôn (tránh ai cũng gọi xóa được). Muốn cron tự dọn
    // thì đặt CRON_SECRET trên Vercel.
    if (!okCleanup && !okCron) {
        return json(res, 401, { error: 'Unauthorized cleanup request' });
    }

    const cutoffIso = new Date(Date.now() - PAYMENT_CODE_RETENTION_DAYS * 24 * 60 * 60 * 1000).toISOString();

    const { data: usedCodes, error: usedError } = await supabase
        .from('payment_codes')
        .delete()
        .eq('is_used', true)
        .lt('used_at', cutoffIso)
        .select('id');

    if (usedError) throw usedError;

    const { data: expiredCodes, error: expiredError } = await supabase
        .from('payment_codes')
        .delete()
        .eq('is_used', false)
        .not('expires_at', 'is', null)
        .lt('expires_at', cutoffIso)
        .select('id');

    if (expiredError) throw expiredError;

    await cleanupRateLimits(supabase);

    return json(res, 200, {
        success: true,
        retention_days: PAYMENT_CODE_RETENTION_DAYS,
        cutoff: cutoffIso,
        deleted: {
            used: Array.isArray(usedCodes) ? usedCodes.length : 0,
            expired: Array.isArray(expiredCodes) ? expiredCodes.length : 0,
        },
    });
}

// =====================================================================
// TÀI KHOẢN NHÂN VIÊN — gộp chung vào endpoint này vì Vercel Hobby giới hạn
// 12 serverless functions. Phân biệt bằng action 'login' / 'staff-*'.
// =====================================================================

const publicAccount = (row) => ({
    id: row.id,
    username: row.username,
    display_name: row.display_name || row.username,
    role: row.role,
    active: row.active,
    created_at: row.created_at,
});

const LOGIN_FAIL_LIMIT = 10;
const LOGIN_FAIL_WINDOW_MS = 15 * 60 * 1000;

async function login(req, res, supabase) {
    const rawUsername = String(req.body?.username || '').trim();
    const password = String(req.body?.password || '');
    if (!rawUsername || !password) {
        return json(res, 400, { error: 'Vui lòng nhập tên đăng nhập và mật khẩu.' });
    }
    // Username trong DB luôn là chữ thường (createStaff ép lower) -> tra cứu cũng hạ chữ thường
    // để nhân viên gõ hoa/thường lệch vẫn đăng nhập được.
    const username = rawUsername.toLowerCase();
    // "Ghi nhớ đăng nhập" -> token sống 30 ngày; không tick -> 12h (mặc định của signToken).
    const remember = req.body?.remember === true || req.body?.remember === 'true';
    const ttl = remember ? REMEMBER_TTL_SECONDS : undefined;

    // Giới hạn đăng nhập SAI theo IP (trước 2026-10-06 thử mật khẩu không giới hạn, mật khẩu nhân viên
    // tối thiểu chỉ 6 ký tự).
    const rateKey = `login:${clientIp(req)}`;
    // 1) Tài khoản trong DB.
    const [doc, { data, error }] = await Promise.all([
        docLuot(supabase, rateKey),
        supabase.from('staff_accounts').select('*').eq('username', username).maybeSingle(),
    ]);
    if (error) throw error;
    const khoaDangNhap = (giay) => json(res, 429, { error: `Đăng nhập sai quá nhiều lần. Thử lại sau ${Math.ceil(giay / 60)} phút.` });
    const saiMatKhau = () => json(res, 401, { error: 'Sai tên đăng nhập hoặc mật khẩu.' });
    let khoa = giayKhoa(doc, rateKey, LOGIN_FAIL_LIMIT);
    if (khoa > 0) return khoaDangNhap(khoa);
    const chot = (sai) => chotLuot(supabase, rateKey, LOGIN_FAIL_LIMIT, LOGIN_FAIL_WINDOW_MS, sai, doc);

    if (data) {
        const dungMatKhau = data.active && verifyPassword(password, data.password_hash);
        khoa = await chot(data.active && !dungMatKhau);
        if (khoa > 0) return khoaDangNhap(khoa);
        if (!data.active) return json(res, 403, { error: 'Tài khoản đã bị khóa.' });
        if (!dungMatKhau) return saiMatKhau();
        const token = signToken({ u: data.username, r: data.role, mk: data.password_hash }, ttl);
        return json(res, 200, {
            token,
            username: data.username,
            display_name: data.display_name || data.username,
            role: data.role,
        });
    }

    // 2) Admin bootstrap từ biến môi trường (dùng khi CHƯA có tài khoản nào, hoặc giữ 1 admin
    //    "phao cứu sinh"). Đặt ADMIN_USERNAME/ADMIN_PASSWORD trên Vercel.
    const envUser = globalThis.process?.env?.ADMIN_USERNAME;
    const envPass = globalThis.process?.env?.ADMIN_PASSWORD;
    const laPhaoCuuSinh = envUser && envPass && username === String(envUser).trim().toLowerCase() && password === envPass;
    khoa = await chot(!laPhaoCuuSinh);
    if (khoa > 0) return khoaDangNhap(khoa);
    if (laPhaoCuuSinh) {
        const token = signToken({ u: username, r: 'admin', mk: envPass }, ttl);
        return json(res, 200, { token, username, display_name: 'Quản trị', role: 'admin' });
    }

    return saiMatKhau();
}

async function listStaff(req, res, supabase) {
    if (!(await requireActiveAdmin(req, res, supabase))) return undefined;
    const { data, error } = await supabase
        .from('staff_accounts')
        .select('*')
        .order('created_at', { ascending: true });
    if (error) throw error;
    return json(res, 200, Array.isArray(data) ? data.map(publicAccount) : []);
}

async function createStaff(req, res, supabase) {
    if (!(await requireActiveAdmin(req, res, supabase))) return undefined;
    const username = String(req.body?.username || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    const displayName = String(req.body?.display_name || '').trim() || username;
    const role = req.body?.role === 'admin' ? 'admin' : 'staff';

    if (!/^[a-z0-9_.-]{3,32}$/.test(username)) {
        return json(res, 400, { error: 'Tên đăng nhập 3-32 ký tự, chỉ chữ thường/số/._-' });
    }
    if (password.length < 6) {
        return json(res, 400, { error: 'Mật khẩu tối thiểu 6 ký tự.' });
    }

    const { data, error } = await supabase
        .from('staff_accounts')
        .insert({ username, password_hash: hashPassword(password), display_name: displayName, role })
        .select()
        .single();

    if (error) {
        if (error.code === '23505') return json(res, 409, { error: 'Tên đăng nhập đã tồn tại.' });
        throw error;
    }
    return json(res, 201, publicAccount(data));
}

// Còn admin đang hoạt động nào KHÁC tài khoản này không -> chặn khoá / xoá admin cuối cùng, tránh tự khóa mình khỏi hệ thống.
async function laAdminCuoi(supabase, id) {
    const { data, error } = await supabase
        .from('staff_accounts').select('id').eq('role', 'admin').eq('active', true);
    if (error) throw error;
    const ds = (data || []).map((a) => String(a.id));
    return ds.length === 1 && ds[0] === id;
}

async function toggleStaff(req, res, supabase) {
    if (!(await requireActiveAdmin(req, res, supabase))) return undefined;
    const id = String(req.body?.id || '').trim();
    const active = Boolean(req.body?.active);
    if (!id) return json(res, 400, { error: 'Thiếu ID tài khoản.' });
    if (!active && await laAdminCuoi(supabase, id)) return json(res, 400, { error: 'Không thể khóa tài khoản Quản trị cuối cùng.' });

    const { data, error } = await supabase
        .from('staff_accounts')
        .update({ active })
        .eq('id', id)
        .select()
        .single();
    if (error) throw error;
    return json(res, 200, publicAccount(data));
}

async function resetStaffPassword(req, res, supabase) {
    const admin = await requireActiveAdmin(req, res, supabase);
    if (!admin) return undefined;
    const id = String(req.body?.id || '').trim();
    const password = String(req.body?.password || '');
    if (!id) return json(res, 400, { error: 'Thiếu ID tài khoản.' });
    if (password.length < 6) return json(res, 400, { error: 'Mật khẩu tối thiểu 6 ký tự.' });

    const { data, error } = await supabase
        .from('staff_accounts')
        .update({ password_hash: hashPassword(password) })
        .eq('id', id)
        .select()
        .single();
    if (error) throw error;
    // Đổi mật khẩu của chính mình: cấp lại token cho máy đang dùng (giữ nguyên hạn), các máy khác phải đăng nhập lại.
    const token = data.username === admin.u
        ? signToken({ u: data.username, r: data.role, mk: data.password_hash }, Math.max(60, Number(admin.exp || 0) - Math.floor(Date.now() / 1000)))
        : undefined;
    return json(res, 200, { ...publicAccount(data), token });
}

async function renameStaff(req, res, supabase) {
    if (!(await requireActiveAdmin(req, res, supabase))) return undefined;
    const id = String(req.body?.id || '').trim();
    const displayName = String(req.body?.display_name || '').trim();
    if (!id) return json(res, 400, { error: 'Thiếu ID tài khoản.' });
    if (!displayName) return json(res, 400, { error: 'Tên hiển thị không được để trống.' });
    if (displayName.length > 60) return json(res, 400, { error: 'Tên hiển thị tối đa 60 ký tự.' });

    const { data, error } = await supabase
        .from('staff_accounts')
        .update({ display_name: displayName })
        .eq('id', id)
        .select()
        .single();
    if (error) throw error;
    return json(res, 200, publicAccount(data));
}

async function deleteStaff(req, res, supabase) {
    if (!(await requireActiveAdmin(req, res, supabase))) return undefined;
    const id = String(req.body?.id || '').trim();
    if (!id) return json(res, 400, { error: 'Thiếu ID tài khoản.' });

    if (await laAdminCuoi(supabase, id)) return json(res, 400, { error: 'Không thể xóa tài khoản Quản trị cuối cùng.' });

    const { error } = await supabase.from('staff_accounts').delete().eq('id', id);
    if (error) throw error;
    return json(res, 200, { success: true });
}

// ---------------- XÚC XẮC ƯU ĐÃI ----------------
// Trang /admin/xuc-xac: nhân viên lắc 1 viên cho khách. KẾT QUẢ DO SERVER QUYẾT (crypto.randomInt, theo tỉ lệ admin đặt,
// không đặt thì đều 1/6) và ghi vào bảng dice_rolls TRƯỚC khi trả về -> nhân viên không chọn được mặt trên máy, lắc lại
// bao nhiêu lần admin cũng thấy hết. Cấu hình: app_configs key 'xuc_xac'
// { bat, hien_nv, uu_dai: { '1': '...' }, ty_le: { '1': 40, ... } | null }. hien_nv=false: nhân viên không thấy mục
// Xúc xắc trên menu và không lắc được; admin vẫn vào được để cài.
// Bảng dice_rolls tạo bằng db/xuc_xac.sql.
const KHOA_XUC_XAC = 'xuc_xac';
const thieuBang = (error) => /Could not find the table|does not exist|42P01/i.test(String(error?.message || error?.code || ''));

// Tỉ lệ % từng mặt (0..100, lẻ 1 chữ số), cộng lại phải đúng 100. Không hợp lệ -> null (= đều 1/6).
function tyLeHopLe(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const ra = {};
    let tong = 0;
    for (let m = 1; m <= 6; m += 1) {
        const v = Number(raw[m]);
        if (!Number.isFinite(v) || v < 0 || v > 100) return null;
        ra[m] = Math.round(v * 10) / 10;
        tong += ra[m];
    }
    return Math.abs(tong - 100) < 0.05 ? ra : null;
}

function chonMat(tyLe) {
    if (!tyLe) return randomInt(1, 7);
    // Đổi % sang trọng số nguyên (phần nghìn) rồi bốc một số trong [0, tổng).
    const w = [1, 2, 3, 4, 5, 6].map((m) => Math.round(tyLe[m] * 10));
    let r = randomInt(0, w.reduce((a, x) => a + x, 0));
    for (let i = 0; i < 6; i += 1) {
        if (r < w[i]) return i + 1;
        r -= w[i];
    }
    return 6;
}

async function docCauHinhXucXac(supabase) {
    const { data, error } = await supabase.from('app_configs').select('config').eq('key', KHOA_XUC_XAC).maybeSingle();
    if (error && !thieuBang(error)) throw error; // đọc hỏng không phải là chưa cài: chương trình đang tắt sẽ thành đang bật
    const c = data?.config && typeof data.config === 'object' && !Array.isArray(data.config) ? data.config : {};
    const uuDai = {};
    for (let m = 1; m <= 6; m += 1) uuDai[m] = String(c.uu_dai?.[m] ?? '').slice(0, 80);
    return { bat: c.bat !== false, hien_nv: c.hien_nv !== false, uu_dai: uuDai, ty_le: tyLeHopLe(c.ty_le) };
}

async function tenHienThi(supabase, username) {
    const { data } = await supabase.from('staff_accounts').select('display_name').eq('username', username).maybeSingle();
    return data?.display_name || username;
}

async function lacXucXac(req, res, supabase) {
    const claims = await requireActiveUser(req, res, supabase);
    if (!claims) return undefined;
    const cfg = await docCauHinhXucXac(supabase);
    if (!cfg.bat) return json(res, 403, { success: false, message: 'Chương trình xúc xắc đang tắt.' });
    if (!cfg.hien_nv && claims.r !== 'admin') return json(res, 403, { success: false, message: 'Mục xúc xắc đang ẩn.' });

    const mat = chonMat(cfg.ty_le);
    const { data, error } = await supabase
        .from('dice_rolls')
        .insert({
            face: mat,
            uu_dai: cfg.uu_dai[mat] || null,
            staff_username: claims.u,
            staff_name: await tenHienThi(supabase, claims.u),
        })
        .select()
        .single();
    if (error && thieuBang(error)) return json(res, 503, { success: false, message: 'Chưa tạo bảng dice_rolls (chạy db/xuc_xac.sql).' });
    if (error) throw error;
    return json(res, 200, { success: true, roll: data });
}

async function luuCauHinhXucXac(req, res, supabase) {
    if (!(await requireActiveAdmin(req, res, supabase))) return undefined;
    const uuDai = {};
    for (let m = 1; m <= 6; m += 1) uuDai[m] = String(req.body?.uu_dai?.[m] ?? '').trim().slice(0, 80);
    // ty_le null/bỏ trống = đều 1/6; có gửi thì phải hợp lệ (đủ 6 mặt, tổng 100%).
    let tyLe = null;
    if (req.body?.ty_le != null) {
        tyLe = tyLeHopLe(req.body.ty_le);
        if (!tyLe) return json(res, 400, { success: false, message: 'Tỉ lệ 6 mặt phải cộng lại đúng 100%.' });
    }
    const config = { bat: req.body?.bat !== false, hien_nv: req.body?.hien_nv !== false, uu_dai: uuDai, ty_le: tyLe };
    const { error } = await supabase.from('app_configs').upsert(
        { key: KHOA_XUC_XAC, config, updated_at: new Date().toISOString() },
        { onConflict: 'key' },
    );
    if (error) throw error;
    return json(res, 200, { success: true, ...config });
}

// Lịch sử: admin thấy mọi lượt, nhân viên chỉ thấy lượt của mình (admin thêm ?cua_toi=1 để chỉ lấy lượt của mình).
// ?ngay=1|7|30 (1 = từ 0h hôm nay giờ VN).
async function lichSuXucXac(req, res, supabase) {
    const claims = await requireActiveUser(req, res, supabase);
    if (!claims) return undefined;
    const ngay = [1, 7, 30].includes(Number(req.query?.ngay)) ? Number(req.query.ngay) : 1;
    const VN = 7 * 3600000;
    const dauNgayVn = Math.floor((Date.now() + VN) / 86400000) * 86400000 - VN;
    const tu = new Date(dauNgayVn - (ngay - 1) * 86400000).toISOString();

    try {
        const rolls = await docHet((dau, cuoi) => {
            let q = supabase
                .from('dice_rolls')
                .select('id, face, uu_dai, staff_username, staff_name, created_at')
                .gte('created_at', tu);
            if (claims.r !== 'admin' || req.query?.cua_toi) q = q.eq('staff_username', claims.u);
            return q.order('created_at', { ascending: false }).range(dau, cuoi);
        });
        return json(res, 200, { ngay, rolls });
    } catch (error) {
        if (thieuBang(error)) return json(res, 200, { thieu_bang: true, ngay, rolls: [] });
        throw error;
    }
}

export default async function handler(req, res) {
    if (handleOptions(req, res)) return;

    try {
        const supabase = getSupabaseAdmin();

        if (req.method === 'POST') {
            const action = String(req.body?.action || req.query?.action || '').trim();
            // --- mã thanh toán ---
            if (action === 'generate') return await generateCodes(req, res, supabase);
            if (action === 'validate') return await validateCode(req, res, supabase);
            if (action === 'use') return await markCodeUsed(req, res, supabase);
            if (action === 'stock') return await getStock(req, res, supabase);
            if (action === 'claim') return await claimCode(req, res, supabase);
            if (action === 'set-session') return await setCodeSession(req, res, supabase);
            if (action === 'set-note') return await setCodeNote(req, res, supabase);
            if (action === 'cleanup') return await cleanupPaymentCodes(req, res, supabase);
            // --- xúc xắc ưu đãi ---
            if (action === 'dice-roll') return await lacXucXac(req, res, supabase);
            // --- tích điểm SĐT (lib/tichDiem.js). Booth không đăng nhập: td-cong / td-doi tự kiểm lượt chụp, PIN. ---
            if (action === 'td-cong' || action === 'td-doi') {
                const kq = action === 'td-cong' ? await congDau(supabase, req.body) : await doiDiem(supabase, req);
                return json(res, kq.status, kq.body);
            }
            if (action === 'td-nv-xem' || action === 'td-nv-sua' || action === 'td-nv-pin' || action === 'td-tong') {
                const claims = await requireActiveUser(req, res, supabase);
                if (!claims) return undefined;
                if (action === 'td-tong' && claims.r !== 'admin') return json(res, 403, { error: 'Chỉ admin.' });
                const kq = action === 'td-nv-xem' ? await nvXem(supabase, req.body?.phone)
                    : action === 'td-nv-sua' ? await nvSuaDau(supabase, req.body, claims.u)
                        : action === 'td-nv-pin' ? await nvPin(supabase, req.body, claims.u)
                            : await adminTongQuan(supabase);
                return json(res, kq.status, kq.body);
            }
            if (action === 'dice-config') return await luuCauHinhXucXac(req, res, supabase);
            // --- tài khoản nhân viên ---
            if (action === 'login') return await login(req, res, supabase);
            if (action === 'staff-list') return await listStaff(req, res, supabase);
            if (action === 'staff-create') return await createStaff(req, res, supabase);
            if (action === 'staff-toggle') return await toggleStaff(req, res, supabase);
            if (action === 'staff-reset') return await resetStaffPassword(req, res, supabase);
            if (action === 'staff-rename') return await renameStaff(req, res, supabase);
            if (action === 'staff-delete') return await deleteStaff(req, res, supabase);
            return json(res, 400, { error: 'Invalid action' });
        }

        if (req.method !== 'GET') return methodNotAllowed(res);

        const getAction = String(req.query?.action || '').trim();
        if (getAction === 'cleanup') return await cleanupPaymentCodes(req, res, supabase);
        if (getAction === 'staff-list') return await listStaff(req, res, supabase);
        if (getAction === 'stock') return await getStock(req, res, supabase);
        if (getAction === 'dice-list') return await lichSuXucXac(req, res, supabase);
        if (getAction === 'dice-config') {
            const claims = await requireActiveUser(req, res, supabase);
            if (!claims) return undefined;
            const cfg = await docCauHinhXucXac(supabase);
            // Tỉ lệ chỉ admin xem.
            if (claims.r !== 'admin') delete cfg.ty_le;
            return json(res, 200, cfg);
        }

        // Xem danh sách mã BẮT BUỘC đăng nhập + tài khoản còn active (khóa là chặn ngay).
        const claims = await requireActiveUser(req, res, supabase);
        if (!claims) return undefined;

        // Nhân viên CHỈ thấy mã DO MÌNH đã lấy (không thấy kho / mã người khác) -> buộc phải
        // "Lấy mã" để có mã, đảm bảo truy vết. Admin thấy toàn bộ.
        let rows = await docHet((from, to) => {
            let q = supabase.from('payment_codes').select('*');
            if (claims.r !== 'admin') q = q.eq('claimed_by', claims.u);
            return q.order('created_at', { ascending: false }).order('id', { ascending: false }).range(from, to);
        });
        // Kèm TÊN HIỂN THỊ của nhân viên đã lấy mã (claimed_by lưu username -> map display_name).
        const usernames = [...new Set(rows.map((r) => r.claimed_by).filter(Boolean))];
        if (usernames.length) {
            const { data: accs } = await supabase
                .from('staff_accounts')
                .select('username, display_name')
                .in('username', usernames);
            const nameMap = {};
            (accs || []).forEach((a) => { nameMap[a.username] = a.display_name || a.username; });
            rows = rows.map((r) => ({
                ...r,
                claimed_by_name: r.claimed_by === 'tich_diem' ? 'Thẻ tích điểm' : r.claimed_by ? (nameMap[r.claimed_by] || r.claimed_by) : '',
            }));
        }

        return json(res, 200, rows);
    } catch (error) {
        console.error('Fetch payment codes failed:', error);
        return json(res, 500, { error: error.message || 'Fetch payment codes failed' });
    }
}
