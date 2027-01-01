// Giới hạn số lần thử SAI theo IP / SĐT (nhập mã thanh toán, đăng nhập trang quản lý) — chặn dò mã 6 số / dò
// mật khẩu. Đếm ở bảng rate_limits trên Supabase để mọi instance serverless dùng chung; bảng chưa tạo
// thì tạm đếm trong bộ nhớ của instance (yếu hơn: Vercel có thể chạy nhiều instance) và log nhắc tạo bảng.
// Lỗi của chính bộ đếm KHÔNG được chặn khách: lỗi thì coi như chưa vượt (ưu tiên khách trả tiền được).
//
// SQL tạo bảng (chạy 1 lần trong Supabase SQL Editor) — xem supabase_schema.sql:
//   create table if not exists rate_limits (key text primary key, count integer not null default 0,
//     reset_at timestamptz not null);
//   alter table rate_limits enable row level security;   -- không policy: chỉ service role đọc/ghi

const memory = new Map();
let warned = false;

const isMissingTable = (error) => /Could not find the table|does not exist|42P01/i
    .test(`${error?.message || ''} ${error?.code || ''}`);

function warnOnce() {
    if (warned) return;
    warned = true;
    console.warn('rate_limits: chua co bang tren Supabase -> tam dem trong bo nho instance');
}

// IP khách do Vercel gắn (x-real-ip / x-forwarded-for do Vercel ghi đè, khách không tự đặt được).
export function clientIp(req) {
    const h = req.headers || {};
    const ip = h['x-real-ip'] || String(h['x-forwarded-for'] || '').split(',')[0] || req.socket?.remoteAddress;
    return String(ip || 'unknown').trim();
}

async function readEntry(supabase, key) {
    const { data, error } = await supabase
        .from('rate_limits')
        .select('key, count, reset_at')
        .eq('key', key)
        .maybeSingle();
    if (error) {
        if (isMissingTable(error)) return { fallback: true };
        throw error;
    }
    return { row: data ? { count: Number(data.count || 0), resetAt: Date.parse(data.reset_at), reset_at: data.reset_at } : null };
}

const ngu = (ms) => new Promise((ok) => setTimeout(ok, ms));
const SO_LAN_GHI = 6;

// Đọc bộ đếm. Gọi SONG SONG với việc tra mã / thẻ / tài khoản để khách không phải chờ thêm. Không bao giờ ném lỗi.
export async function docLuot(supabase, key) {
    try {
        return await readEntry(supabase, key);
    } catch (error) {
        console.error('rate_limits: loi -> bo qua gioi han', error);
        return { loi: true };
    }
}

// Số giây còn bị khoá theo lần đọc đó; 0 = chưa khoá.
export function giayKhoa(doc, key, limit) {
    const cur = doc?.fallback ? memory.get(key) : doc?.row;
    const now = Date.now();
    return cur && cur.resetAt > now && cur.count >= limit ? Math.ceil((cur.resetAt - now) / 1000) : 0;
}

// CHỐT một lần thử: gọi khi đã biết đúng / sai nhưng CHƯA trả lời. Trả 0 = được trả lời; > 0 = số giây còn bị khoá (trả 429,
// đừng để lộ đúng hay sai). Trước 2026-12-18 chỉ ghi sau khi thử sai: gửi hàng trăm yêu cầu cùng lúc thì tất cả đều đọc thấy
// "chưa vượt" và được thử hết. Giờ MỌI lần thử, cả đúng lẫn sai, phải ghi được bộ đếm theo đúng giá trị vừa đọc mới được trả
// lời; lần sai cộng 1, lần đúng giữ nguyên số (không tốn lượt của khách). Cả lượt vẫn chỉ 2 lượt hỏi DB như trước.
export async function chotLuot(supabase, key, limit, windowMs, sai, doc) {
    if (doc?.loi) return 0;
    try {
        let entry = doc;
        for (let lan = 0; lan < SO_LAN_GHI; lan += 1) {
            if (!entry) entry = await readEntry(supabase, key);
            const khoa = giayKhoa(entry, key, limit);
            if (khoa > 0) return khoa;
            const now = Date.now();
            const cur = entry.fallback ? memory.get(key) : entry.row;
            const con = cur && cur.resetAt > now; // cửa sổ bắt đầu từ lần thử đầu tiên, hết cửa sổ thì đếm lại
            const count = (con ? cur.count : 0) + (sai ? 1 : 0);
            if (entry.fallback) {
                warnOnce();
                memory.set(key, { count, resetAt: con ? cur.resetAt : now + windowMs });
                if (memory.size > 5000) {
                    for (const [k, v] of memory) if (!(v.resetAt > now)) memory.delete(k);
                }
                return 0;
            }
            const moi = { count, reset_at: con ? cur.reset_at : new Date(now + windowMs).toISOString() };
            if (!cur) {
                const { error } = await supabase.from('rate_limits').insert({ key, ...moi });
                if (!error) return 0;
                if (error.code !== '23505') throw error;
            } else if (await doiDem(supabase, key, cur, moi)) return 0;
            entry = null;
            await ngu(15 + Math.floor(Math.random() * 50 * (lan + 1)));
        }
        // Quá nhiều yêu cầu cùng lúc trên một khoá: không phải khách bấm tay.
        return 5;
    } catch (error) {
        console.error('rate_limits: loi -> bo qua gioi han', error);
        return 0;
    }
}

async function doiDem(supabase, key, cu, moi) {
    const { data, error } = await supabase.from('rate_limits').update(moi)
        .eq('key', key).eq('count', cu.count).eq('reset_at', cu.reset_at)
        .select('key').maybeSingle();
    if (error) throw error;
    return !!data;
}

// Mở khoá một số (nhân viên vừa đặt lại PIN giúp khách). Lỗi thì thôi: hết cửa sổ khoá tự mở.
export async function xoaLuot(supabase, key) {
    memory.delete(key);
    try {
        const { error } = await supabase.from('rate_limits').delete().eq('key', key);
        if (error && !isMissingTable(error)) throw error;
    } catch (error) {
        console.error('rate_limits: mo khoa loi', error);
    }
}

// Dọn dòng đã hết hạn (gọi từ cron dọn mã hằng ngày). Bảng chưa có thì thôi.
export async function cleanupRateLimits(supabase) {
    try {
        const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
        const { error } = await supabase.from('rate_limits').delete().lt('reset_at', cutoff);
        if (error && !isMissingTable(error)) throw error;
    } catch (error) {
        console.error('rate_limits: don loi', error);
    }
}
