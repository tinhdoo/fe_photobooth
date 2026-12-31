import { getSupabaseAdmin, handleOptions, json, methodNotAllowed } from '../lib/supabase.js';
import { requireActiveAdmin, verifyAccountPassword } from '../lib/auth.js';
import { suaCauHinhApp } from '../lib/cauHinh.js';
import { collectSessionR2Keys, removeR2Keys } from './sessions.js';

function isMissingTable(error) {
    return /Could not find the table|does not exist/i.test(error?.message || '');
}

function toNumber(value) {
    const num = Number(value || 0);
    return Number.isFinite(num) ? num : 0;
}

function txDate(tx) {
    return tx.used_at || tx.paid_at || tx.created_at || new Date().toISOString();
}

function inRange(tx, startDate, endDate) {
    const time = new Date(txDate(tx)).getTime();
    if (startDate && time < new Date(startDate).getTime()) return false;
    if (endDate && time > new Date(endDate).getTime()) return false;
    return true;
}

function matchesMethod(tx, method) {
    if (!method) return true;
    const current = String(tx.payment_method || tx.provider || '').toLowerCase();
    if (method === 'qr') return current.includes('qr') || current.includes('sepay');
    if (method === 'code') return current.includes('code');
    // Lượt trả kết hợp (tiền mặt + QR, mã + tiền mặt...) cũng có tiền trong két. Trước 2026-12-18 chỉ lấy đúng 'cash' nên
    // đối két luôn thấy thừa tiền.
    if (method === 'cash') return current.includes('cash');
    return current === method;
}

// Phần tiền của MỘT hình thức (cash | qr) trong lượt, đã bỏ phần voucher che. Lọc theo hình thức thì cộng phần này, không
// cộng cả giá lượt.
export function phanTien(tx, method) {
    const gia = toNumber(tx.value);
    const m = String(tx.payment_method || '').toLowerCase();
    const giaMa = m.includes('code') ? (toNumber(tx.payment_code_applied) || toNumber(tx.payment_code_value) || gia) : 0;
    const thuc = Math.max(0, gia - Math.min(giaMa, gia));
    const coTienMat = m.includes('cash');
    const coQr = m.includes('qr') || m.includes('sepay');
    if (method === 'cash') return !coTienMat ? 0 : coQr ? Math.min(Math.max(toNumber(tx.cash_inserted), 0), thuc) : thuc;
    if (method === 'qr') return !coQr ? 0 : coTienMat ? thuc - phanTien(tx, 'cash') : thuc;
    return gia;
}

function methodLabel(method) {
    const value = String(method || 'cash').toLowerCase();
    if (value === 'cash') return 'Tiền mặt';
    if (value === 'qr' || value === 'sepay') return 'Chuyển khoản QR';
    if (value === 'code') return 'Mã thanh toán';
    if (value === 'code+cash') return 'Mã + tiền mặt';
    if (value === 'code+qr') return 'Mã + QR';
    if (value === 'cash+qr') return 'Tiền mặt + QR';
    if (value === 'code+cash+qr') return 'Mã + tiền mặt + QR';
    return method || 'Không xác định';
}

function detailLabel(method, paymentCode, sepayCode) {
    const parts = [];
    if (paymentCode) parts.push(`Mã: ${paymentCode}`);
    if (sepayCode) parts.push(`QR: ${sepayCode}`);
    if (!parts.length && (method === 'qr' || method === 'sepay')) parts.push('SePay');
    return parts.join(' • ');
}

function normalizeMeta(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    return value;
}

function pickPaymentCode(row, meta = normalizeMeta(row?.meta_data)) {
    return meta.payment_code
        || meta.paymentCode
        || meta.code
        || meta.voucher_code
        || meta.voucherCode
        || row?.payment_code
        || null;
}

function pickSepayCode(row, meta = normalizeMeta(row?.meta_data)) {
    return meta.sepay_order_code
        || meta.sepayOrderCode
        || meta.sepay_code
        || row?.sepay_order_code
        || row?.code
        || null;
}

function tienThuaCua(session, meta, paymentMethod) {
    const ghi = toNumber(meta.tien_thua);
    if (ghi > 0) return ghi;
    const m = String(paymentMethod || '').toLowerCase();
    const coQr = m.includes('qr') || m.includes('sepay');
    const qr = toNumber(meta.qr_paid);
    if (coQr && !qr) return 0; // không biết chuyển khoản thực nhận bao nhiêu
    const thu = toNumber(meta.cash_inserted) + qr + toNumber(meta.payment_code_applied || meta.paymentCodeApplied);
    return Math.max(0, thu - toNumber(session.amount));
}

function normalizeSessionTransaction(session, source = 'session') {
    const meta = normalizeMeta(session.meta_data);
    const paymentMethod = session.payment_method || meta.payment_method || 'cash';
    const paymentCode = pickPaymentCode(session, meta);
    const sepayCode = pickSepayCode(session, meta);
    const id = session.uuid || session.session_id || session.id;

    return {
        id,
        code: paymentCode || sepayCode || paymentMethod,
        value: toNumber(session.amount),
        status: session.status || 'active',
        used_at: session.created_at || session.updated_at || session.paid_at,
        created_at: session.created_at || session.updated_at || session.paid_at,
        payment_method: paymentMethod,
        payment_code: paymentCode,
        payment_code_value: meta.payment_code_value || meta.paymentCodeValue || null,
        payment_code_applied: meta.payment_code_applied || meta.paymentCodeApplied || null,
        // Tiền mặt máy đếm được cho lượt -> trang Doanh thu tách phần tiền mặt của lượt trả kết hợp
        // (tiền mặt + QR, từ booth 0.0.23).
        cash_inserted: toNumber(meta.cash_inserted),
        // Khách trả THỪA (máy không thối / chuyển khoản dư): booth >= 0.0.39 gửi tien_thua; lượt cũ suy từ số máy đếm +
        // chuyển khoản thực nhận (qr_paid) khi có đủ dữ liệu.
        tien_thua: tienThuaCua(session, meta, paymentMethod),
        sepay_order_code: sepayCode,
        // Mọi đơn QR của lượt (hiếm khi > 1) -> mergeTransactions ghép đủ, không tính đơn nào thành giao dịch riêng.
        sepay_order_codes: Array.isArray(meta.sepay_order_codes) ? meta.sepay_order_codes.map(String) : [],
        method_label: methodLabel(paymentMethod),
        detail_label: detailLabel(paymentMethod, paymentCode, sepayCode),
        source,
        device_id: meta.device_id || null,
        // Khách IN THÊM ở màn Kết quả (booth 0.0.29): giao dịch riêng, gắn với lượt gốc (in_them_cho).
        in_them: meta.loai === 'in_them',
    };
}

// Tên bucket không đổi giữa các lần gọi -> nhớ trong lambda còn ấm, khỏi listBuckets mỗi lần mở trang.
let bucketDaDo = null;
async function resolveBucket(supabase) {
    if (bucketDaDo) return bucketDaDo;
    const configuredBucket = process.env.SUPABASE_BUCKET || 'tomato';
    const { data, error } = await supabase.storage.listBuckets();
    if (error) throw error;

    const buckets = Array.isArray(data) ? data : [];
    if (buckets.some((item) => item.name === configuredBucket)) bucketDaDo = configuredBucket;
    else if (buckets.length > 0) bucketDaDo = buckets[0].name;
    else return configuredBucket;
    return bucketDaDo;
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

// Xóa sạch mọi file dưới 1 prefix. Lặp nhiều lượt (list giới hạn 1000) cho tới khi rỗng,
// vì mỗi lượt đã xóa sẽ giải phóng chỗ cho lượt sau — an toàn cả khi thư mục có > 1000 file.
async function wipeStoragePrefix(supabase, bucket, prefix, maxPasses = 25) {
    let removed = 0;
    for (let pass = 0; pass < maxPasses; pass += 1) {
        const files = await listFilesRecursive(supabase, bucket, prefix);
        if (files.length === 0) break;
        removed += await removeStoragePaths(supabase, bucket, files.map((file) => file.path));
    }
    return removed;
}

// Xóa toàn bộ bản ghi 1 bảng trong một lệnh. Không liệt kê id lên URL: vài trăm uuid là quá giới hạn độ dài, lệnh hỏng giữa
// chừng (đã xoá mã thanh toán mà lượt chụp còn nguyên). Bỏ qua nếu bảng không tồn tại.
async function deleteAllRows(supabase, table) {
    const { count, error } = await supabase.from(table).delete({ count: 'exact' }).not('id', 'is', null);
    if (error && isMissingTable(error)) return 0;
    if (error) throw error;
    return count || 0;
}

// Hard reset: xóa THẬT mọi dữ liệu liên quan doanh thu khỏi database + storage.
// KHÔNG THỂ KHÔI PHỤC. Gồm: mã thanh toán, session, giao dịch QR, upload mobile,
// và toàn bộ file ảnh/motion/session-json trong storage.
const XOA_ANH_TOI_DA_MS = 40 * 1000;
async function hardResetRevenueData(supabase) {
    const batDau = Date.now();
    const bucket = await resolveBucket(supabase);

    // Ảnh khách nằm trên R2, chỉ tìm được qua các dòng sắp xoá -> xoá ảnh TRƯỚC. Lượt 'expired' đã dọn ảnh rồi.
    const conAnh = await fetchAllPaged((from, to) => supabase
        .from('photo_sessions')
        .select('id, composite_public_id, photos, meta_data')
        .neq('status', 'expired')
        .order('id', { ascending: true })
        .range(from, to));
    // Xoá theo từng nhóm lượt và đánh dấu nhóm đã xong: vài nghìn ảnh không kịp trong một lần chạy (Vercel cắt ở 60 giây), lần bấm
    // sau làm tiếp phần còn lại thay vì xoá lại từ đầu rồi bị cắt mãi. Số liệu doanh thu còn nguyên tới khi hết sạch ảnh.
    for (let i = 0; i < conAnh.length; i += 40) {
        if (Date.now() - batDau > XOA_ANH_TOI_DA_MS) {
            throw new Error(`Đã xoá ảnh của ${i}/${conAnh.length} lượt chụp, chưa xoá doanh thu. Bấm xoá lần nữa để làm tiếp.`);
        }
        const nhom = conAnh.slice(i, i + 40);
        const { hong } = await removeR2Keys([...new Set(nhom.flatMap(collectSessionR2Keys))], 24);
        if (hong.size) throw new Error(`Còn ${hong.size} ảnh chưa xoá được nên chưa xoá doanh thu. Hãy thử lại.`);
        const { error } = await supabase.from('photo_sessions').update({ status: 'expired' }).in('id', nhom.map((s) => s.id));
        if (error) throw error;
    }

    // Mã thanh toán xoá sau cùng: có lỗi giữa chừng thì mã chưa bán vẫn còn.
    const deletedSessions = await deleteAllRows(supabase, 'photo_sessions');
    const deletedPayments = await deleteAllRows(supabase, 'payments');
    const deletedMobileUploads = await deleteAllRows(supabase, 'mobile_uploads');
    const deletedCodes = await deleteAllRows(supabase, 'payment_codes');

    let deletedStorageObjects = 0;
    for (const prefix of ['booth', 'cloud', 'mobile', 'sessions']) {
        deletedStorageObjects += await wipeStoragePrefix(supabase, bucket, prefix);
    }

    return {
        deletedCodes,
        deletedSessions,
        deletedPayments,
        deletedMobileUploads,
        deletedStorageObjects,
    };
}

// Liệt kê file session trong storage (một lần gọi) -> chạy SONG SONG với truy vấn DB.
async function listStorageSessionFiles(supabase) {
    const bucket = await resolveBucket(supabase);
    const { data, error } = await supabase.storage
        .from(bucket)
        .list('sessions', {
            limit: 1000,
            sortBy: { column: 'created_at', order: 'desc' },
        });
    if (error) return { bucket, files: [] };
    return { bucket, files: Array.isArray(data) ? data.filter((item) => item.name?.endsWith('.json')) : [] };
}

async function listStorageSessions(supabase, startDate = '', endDate = '', dbUuids = null, daLietKe = null) {
    const { bucket, files: tatCa } = daLietKe || await listStorageSessionFiles(supabase);
    // Session được ghi CẢ vào bảng photo_sessions (đã phân trang đầy đủ ở listDbSessions) LẪN storage
    // JSON -> nguồn storage này chỉ là BẢN TRÙNG (dedup theo uuid trong mergeTransactions). Vì vậy KHÔNG
    // phân trang/không tải hết ở đây (tránh tải hàng nghìn JSON mỗi lần mở dashboard -> timeout serverless);
    // giữ trần 1000 gần nhất như cũ. Doanh thu đầy đủ đã lấy từ DB.
    let files = tatCa;

    // ĐIỂM NẶNG NHẤT: trước đây tải HẾT tới 1000 file JSON mỗi lần mở dashboard. Storage session
    // chỉ là BẢN TRÙNG của DB (dedup theo uuid) và sẽ bị inRange lọc bỏ nếu ngoài khoảng ->
    // chỉ tải file NẰM TRONG khoảng ngày (theo created_at của object, có đệm 1 ngày cận dưới cho
    // chắc). Khoảng hẹp -> từ ~1000 file xuống còn vài file.
    const startBuf = bufferBefore(startDate);
    if (startBuf || endDate) {
        const lo = startBuf ? new Date(startBuf).getTime() : -Infinity;
        const hi = endDate ? new Date(endDate).getTime() : Infinity;
        files = files.filter((file) => {
            const t = new Date(file.created_at || file.updated_at || 0).getTime();
            if (Number.isNaN(t)) return true; // không rõ thời điểm -> giữ lại cho an toàn
            return t >= lo && t <= hi;
        });
    }

    // Bỏ qua file mà DB ĐÃ CÓ (dedup) -> không tải lại bản trùng. DB đầy đủ => gần như 0 file tải.
    if (dbUuids && dbUuids.size) {
        files = files.filter((file) => !dbUuids.has(file.name.replace(/\.json$/, '')));
    }

    const rows = await Promise.all(files.map(async (file) => {
        const { data: blob, error: downloadError } = await supabase.storage
            .from(bucket)
            .download(`sessions/${file.name}`);

        if (downloadError) return null;

        try {
            const session = JSON.parse(await blob.text());
            return normalizeSessionTransaction({
                ...session,
                uuid: session.uuid || file.name.replace(/\.json$/, ''),
                created_at: session.created_at || file.created_at || file.updated_at,
            }, 'storage-session');
        } catch {
            return null;
        }
    }));

    return rows.filter(Boolean);
}

// Nạp HẾT dòng theo trang. PostgREST mặc định chặn ~1000 dòng/req -> nếu chỉ 1 query, doanh thu bị
// THIẾU khi vượt 1000 giao dịch. buildPage(from, to) trả 1 query đã .range(). Dừng khi trang < pageSize.
async function fetchAllPaged(buildPage, pageSize = 1000, maxPages = 500) {
    const all = [];
    for (let page = 0; page < maxPages; page += 1) {
        const from = page * pageSize;
        const { data, error } = await buildPage(from, from + pageSize - 1);
        if (error) {
            if (isMissingTable(error)) return all;
            throw error;
        }
        const rows = Array.isArray(data) ? data : [];
        all.push(...rows);
        if (rows.length < pageSize) break;
    }
    return all;
}

// Khoá meta_data mà normalizeSessionTransaction đọc. CHỈ lấy các khoá này, không lấy cả meta_data:
// mỗi lượt chụp còn mang frame_config, photo_positions, cash_trace (vết byte máy đọc tiền)... nặng
// hàng KB, nhân với mọi lượt từ trước tới nay là vài MB phải kéo từ Supabase mỗi lần mở trang Doanh thu.
// Thêm khoá mới vào normalizeSessionTransaction thì PHẢI thêm vào đây, không thì nó luôn rỗng.
const META_KEYS = [
    'payment_method', 'payment_code', 'paymentCode', 'code', 'voucher_code', 'voucherCode',
    'sepay_order_code', 'sepayOrderCode', 'sepay_code', 'sepay_order_codes',
    'payment_code_value', 'paymentCodeValue', 'payment_code_applied', 'paymentCodeApplied',
    'cash_inserted', 'device_id', 'loai', 'qr_paid', 'tien_thua',
];
// `->` (không phải `->>`) giữ nguyên kiểu JSON: số vẫn là số, mảng vẫn là mảng.
const SESSION_SELECT = ['id', 'uuid', 'payment_method', 'amount', 'status', 'created_at',
    ...META_KEYS.map((k) => `m_${k}:meta_data->${k}`)].join(', ');

function ghepMeta(row) {
    const meta = {};
    META_KEYS.forEach((k) => {
        const v = row[`m_${k}`];
        if (v !== null && v !== undefined) meta[k] = v;
    });
    return { ...row, meta_data: meta };
}

async function listDbSessions(supabase, startDate = '', endDate = '') {
    // txDate session = created_at (chính xác); nới cả hai đầu để ghép được đơn QR của lượt nằm ngoài khoảng, inRange chốt lại:
    //  - cận trên: trả tiền hôm trước, lượt lưu hôm sau (bufferAfter);
    //  - cận dưới: ngân hàng báo trễ, lượt lưu hôm trước còn đơn QR thành 'paid' hôm sau.
    const tuNgay = bufferBefore(startDate);
    const denNgay = bufferAfter(endDate);
    const rows = await fetchAllPaged((from, to) => {
        let q = supabase
            .from('photo_sessions')
            .select(SESSION_SELECT);
        if (tuNgay) q = q.gte('created_at', tuNgay);
        if (denNgay) q = q.lte('created_at', denNgay);
        return q
            .order('created_at', { ascending: false })
            .order('id', { ascending: false }) // tiebreaker -> total order, tránh trùng/sót ở ranh giới trang
            .range(from, to);
    });

    return rows
        .map((session) => normalizeSessionTransaction(ghepMeta(session), 'db-session'))
        .filter((session) => session.id);
}

// Lượt được lưu SAU khi trả tiền: trả 23:49, lưu 00:01 (hoặc mất mạng, hôm sau mới gửi bù). Lọc ngày hôm trước mà không nạp
// lượt đó thì đơn QR thành một giao dịch riêng của hôm trước, hôm sau lại tính lần nữa. Nạp dư rồi inRange chốt lại.
const DEM_SAU_MS = 3 * 24 * 60 * 60 * 1000;
function bufferAfter(iso) {
    if (!iso) return '';
    const t = new Date(iso).getTime();
    return Number.isNaN(t) ? '' : new Date(t + DEM_SAU_MS).toISOString();
}

// Đệm cận dưới 1 ngày: payments có created_at <= paid_at (txDate). Nếu lọc created_at đúng bằng
// startDate có thể sót QR tạo trước nhưng trả trong khoảng. Nới 1 ngày là quá đủ (QR trả ngay).
function bufferBefore(iso, ms = 24 * 60 * 60 * 1000) {
    if (!iso) return '';
    const t = new Date(iso).getTime();
    return Number.isNaN(t) ? '' : new Date(t - ms).toISOString();
}

export async function listPaymentTransactions(supabase, startDate = '', endDate = '') {
    // txDate payment = paid_at || created_at. Lọc created_at (luôn có) với đệm 1 ngày cận dưới ->
    // giảm mạnh số dòng phải nạp mà KHÔNG sót doanh thu (inRange chốt lại chính xác sau).
    const startBuf = bufferBefore(startDate);
    const doc = (chuyenThieu) => fetchAllPaged((from, to) => {
        let q = supabase
            .from('payments')
            // Không select('*'): raw_payload còn giữ cả nội dung chuyển khoản SePay, ở đây chỉ cần device_id.
            .select('id, session_id, code, amount, status, paid_at, created_at, received:raw_payload->transfer->transferAmount, transfers:raw_payload->transfers, device_id:raw_payload->device_id');
        q = chuyenThieu ? q.neq('status', 'paid').not('raw_payload->transfers', 'is', null) : q.eq('status', 'paid');
        if (startBuf) q = q.gte('created_at', startBuf);
        if (endDate) q = q.lte('created_at', endDate);
        return q
            .order('paid_at', { ascending: false, nullsFirst: false })
            .order('id', { ascending: false }) // tiebreaker -> total order, tránh trùng/sót ở ranh giới trang
            .range(from, to);
    });
    // Đơn chưa đủ tiền nhưng ngân hàng ĐÃ nhận một phần: khách chuyển thiếu rồi bỏ đi thì khoản này trước đây không hiện ở đâu.
    // Lượt chụp có dùng đơn này (phần thiếu trả bằng tiền mặt / mã) thì mergeTransactions ghép vào lượt, không tính riêng.
    const [rows, thieu] = await Promise.all([doc(false), doc(true)]);
    const donThieu = thieu.map((payment) => {
        const daNhan = (Array.isArray(payment.transfers) ? payment.transfers : []).reduce((n, t) => n + toNumber(t?.transferAmount), 0);
        return {
            id: payment.session_id || payment.id,
            code: payment.code,
            value: daNhan,
            qr_paid: daNhan,
            tien_thua: 0,
            status: payment.status,
            used_at: payment.created_at,
            created_at: payment.created_at,
            payment_method: 'qr',
            payment_code: null,
            sepay_order_code: payment.code,
            method_label: 'Chuyển khoản thiếu',
            detail_label: `${payment.code} • đơn ${toNumber(payment.amount).toLocaleString('vi-VN')}đ`,
            source: 'payment',
            chuyen_thieu: true,
            device_id: payment.device_id || null,
        };
    }).filter((tx) => tx.value > 0);

    return [...donThieu, ...rows.map((payment) => {
        return {
            id: payment.session_id || payment.id,
            code: payment.code,
            value: toNumber(payment.amount),
            qr_paid: toNumber(payment.received) || toNumber(payment.amount),
            tien_thua: Math.max(0, toNumber(payment.received) - toNumber(payment.amount)),
            status: payment.status,
            used_at: payment.paid_at || payment.created_at,
            created_at: payment.created_at,
            payment_method: 'qr',
            payment_code: null,
            sepay_order_code: payment.code,
            method_label: methodLabel('qr'),
            detail_label: detailLabel('qr', null, payment.code),
            source: 'payment',
            device_id: payment.device_id || null,
        };
    })];
}

// Mốc xoá doanh thu + booth bị ẩn trong MỘT lần đọc, chỉ 2 khoá (config 'app' còn chứa báo cáo booth...).
async function readRevenueFilters(supabase) {
    const { data, error } = await supabase
        .from('app_configs')
        .select('reset_at:config->revenue_reset_at, hidden:config->hidden_booths')
        .eq('key', 'app')
        .maybeSingle();

    if (error && isMissingTable(error)) return { revenueResetAt: null, hiddenBooths: [] };
    if (error) throw error;

    const resetAt = data?.reset_at ? new Date(data.reset_at) : null;
    return {
        revenueResetAt: resetAt && !Number.isNaN(resetAt.getTime()) ? resetAt.toISOString() : null,
        hiddenBooths: Array.isArray(data?.hidden) ? data.hidden.map(String) : [],
    };
}

async function writeRevenueResetAt(supabase) {
    const resetAt = new Date().toISOString();
    await suaCauHinhApp(supabase, (hienTai) => ({ ...hienTai, revenue_reset_at: resetAt }));
    return resetAt;
}

async function clearBoothReports(supabase) {
    // Reset doanh thu cũng xóa báo cáo cuối ngày của booth (giấy còn + tiền mặt),
    // để dòng "💵 Tiền mặt" trên thẻ booth không còn dữ liệu cũ sau khi reset.
    const { error } = await supabase
        .from('app_configs')
        .upsert({
            key: 'booth_reports',
            config: {},
            updated_at: new Date().toISOString(),
        }, { onConflict: 'key' });

    if (error && !isMissingTable(error)) throw error;
    // Báo cáo mỗi máy một dòng (api/devices.js action 'report').
    const { error: rErr } = await supabase.from('app_configs').delete().like('key', 'report:%');
    if (rErr && !isMissingTable(rErr)) throw rErr;
}

// Ẩn / hiện lại một booth ở trang Doanh thu.
async function datAnBooth(supabase, deviceId, an) {
    let ds = [];
    await suaCauHinhApp(supabase, (hienTai) => {
        const bo = (Array.isArray(hienTai.hidden_booths) ? hienTai.hidden_booths.map(String) : []).filter((x) => x !== String(deviceId));
        ds = an ? [...bo, String(deviceId)] : bo;
        return { ...hienTai, hidden_booths: ds };
    });
    return ds;
}

export function mergeTransactions(payments, dbSessions, storageSessions) {
    const bySession = new Map();
    const bySepayCode = new Map(); // gộp session<->payment theo mã QR khi id lệch nhau
    const merged = [];

    [...storageSessions, ...dbSessions].forEach((tx) => {
        if (!tx?.id) return;
        const key = String(tx.id);
        bySession.set(key, tx);
        if (tx.sepay_order_code) bySepayCode.set(String(tx.sepay_order_code), key);
        (tx.sepay_order_codes || []).forEach((code) => bySepayCode.set(String(code), key));
    });

    const receivedBySession = new Map();
    payments.forEach((payment) => {
        // Khớp trực tiếp theo id; nếu trượt thì khớp theo mã SePay (uuid session được tạo
        // muộn hơn session_id của order nên id thường lệch cho cùng một giao dịch).
        let sessionKey = payment.id && bySession.has(String(payment.id)) ? String(payment.id) : '';
        if (!sessionKey && payment.sepay_order_code && bySepayCode.has(String(payment.sepay_order_code))) {
            sessionKey = bySepayCode.get(String(payment.sepay_order_code));
        }
        const sessionTx = sessionKey ? bySession.get(sessionKey) : null;
        if (sessionTx) {
            const sepayCode = sessionTx.sepay_order_code || payment.sepay_order_code;
            const received = (receivedBySession.get(sessionKey) || 0) + (payment.qr_paid || payment.value);
            receivedBySession.set(sessionKey, received);
            const extra = received + toNumber(sessionTx.cash_inserted) + toNumber(sessionTx.payment_code_applied) - toNumber(sessionTx.value);
            bySession.set(sessionKey, {
                ...sessionTx,
                tien_thua: Math.max(0, extra, toNumber(sessionTx.tien_thua)),
                sepay_order_code: sepayCode,
                status: (!payment.chuyen_thieu && payment.status) || sessionTx.status, // phản ánh đã thanh toán
                detail_label: detailLabel(sessionTx.payment_method, sessionTx.payment_code, sepayCode),
            });
            return;
        }

        merged.push(payment);
    });

    merged.push(...bySession.values());

    return merged.sort((a, b) => new Date(txDate(b)).getTime() - new Date(txDate(a)).getTime());
}

// Mã thanh toán -> tên nhân viên đã lấy mã. Đọc HẾT mã đã có người lấy + danh sách nhân viên, chạy song song
// với truy vấn giao dịch (trước đây chờ giao dịch xong mới hỏi mã, rồi mới hỏi nhân viên: thêm 2 lượt nối đuôi).
async function tenNhanVienTheoMa(supabase) {
    const [ma, nv] = await Promise.all([
        fetchAllPaged((from, to) => supabase
            .from('payment_codes')
            .select('code, claimed_by')
            .not('claimed_by', 'is', null)
            .order('code', { ascending: true })
            .range(from, to)),
        supabase.from('staff_accounts').select('username, display_name'),
    ]);
    const ten = {};
    (nv.data || []).forEach((a) => { ten[a.username] = a.display_name || a.username; });
    const kq = new Map();
    ma.forEach((r) => { if (r.claimed_by) kq.set(r.code, ten[r.claimed_by] || r.claimed_by); });
    return kq;
}

// Toàn bộ phần đọc doanh thu. MỌI truy vấn chạy song song: Vercel (hkg1) hỏi Supabase mỗi lượt ~0,4 s, bản cũ
// nối đuôi 5 lượt (tài khoản -> cấu hình -> giao dịch -> mã -> nhân viên) nên mất ~2 s dù dữ liệu chỉ vài trăm dòng.
async function taiDoanhThu(supabase, query) {
    const startDate = query.startDate || '';
    const endDate = query.endDate || '';
    const paymentMethod = query.paymentMethod || '';

    const t0 = Date.now();
    const moc = {};
    const xong = (ten) => (v) => { moc[ten] = Date.now() - t0; return v; };
    const [{ revenueResetAt, hiddenBooths }, payments, dbSessions, daLietKe, maNhanVien] = await Promise.all([
        readRevenueFilters(supabase).then(xong('config')),
        listPaymentTransactions(supabase, startDate, endDate).then(xong('qr')),
        listDbSessions(supabase, startDate, endDate).then(xong('luot')),
        listStorageSessionFiles(supabase).catch(() => ({ bucket: null, files: [] })),
        // Lỗi phụ (thiếu bảng nhân viên...) -> bỏ qua tên, doanh thu vẫn trả bình thường.
        tenNhanVienTheoMa(supabase).catch((e) => { console.warn('Enrich staff_name failed:', e?.message || e); return new Map(); }),
    ]);
    // Giao dịch trước mốc xoá doanh thu bị lọc bỏ ở dưới -> storage cũng chỉ xét từ mốc muộn hơn.
    const tuNgay = [startDate, revenueResetAt].filter(Boolean)
        .sort((a, b) => new Date(b).getTime() - new Date(a).getTime())[0] || '';
    // Storage session chỉ là BẢN TRÙNG của DB -> chỉ tải file mà DB CHƯA có (uuid).
    // DB đầy đủ => 0 file phải tải (thay vì cả trăm/nghìn) mà KHÔNG mất giao dịch nào.
    const dbUuids = new Set(dbSessions.map((s) => String(s.id)));
    const storageSessions = daLietKe.bucket
        ? await listStorageSessions(supabase, tuNgay, endDate, dbUuids, daLietKe)
        : [];
    moc.storage = Date.now() - t0;

    const hiddenSet = new Set(hiddenBooths.map(String));
    const transactions = mergeTransactions(payments, dbSessions, storageSessions)
        .filter((tx) => !revenueResetAt || new Date(txDate(tx)).getTime() >= new Date(revenueResetAt).getTime())
        .filter((tx) => !hiddenSet.has(String(tx.device_id || '')))
        .filter((tx) => inRange(tx, startDate, endDate))
        .filter((tx) => matchesMethod(tx, paymentMethod));

    // Gắn TÊN nhân viên đã lấy mã cho các giao dịch trả bằng Mã thanh toán.
    transactions.forEach((t) => {
        const ten = t.payment_code ? maNhanVien.get(t.payment_code) : null;
        if (ten) t.staff_name = ten;
    });

    if (paymentMethod === 'cash' || paymentMethod === 'qr') {
        transactions.forEach((tx) => { tx.loc = paymentMethod; tx.loc_tien = phanTien(tx, paymentMethod); });
    }
    const tienCua = (tx) => (tx.loc ? tx.loc_tien : toNumber(tx.value));

    const totalRevenue = transactions.reduce((sum, tx) => sum + tienCua(tx), 0);
    const paymentBreakdown = transactions.reduce((acc, tx) => {
        const key = tx.payment_method || 'unknown';
        acc[key] = (acc[key] || 0) + tienCua(tx);
        return acc;
    }, {});

    moc.tong = Date.now() - t0;
    console.log('[revenue] ms', JSON.stringify(moc), 'tx', transactions.length,
        'rows', payments.length, dbSessions.length, 'storage', storageSessions.length);
    return {
        moc,
        body: { totalRevenue, transactions, paymentBreakdown, chartData: [], revenueResetAt, hiddenBooths },
    };
}

export default async function handler(req, res) {
    if (handleOptions(req, res)) return;

    try {
        const supabase = getSupabaseAdmin();

        // Xem doanh thu: bắt đầu đọc dữ liệu NGAY, song song với bước kiểm tài khoản (cũng là một lần hỏi
        // Supabase ~0,4 s). Kiểm không qua thì dữ liệu bị bỏ, không gửi đi đâu.
        const duLieu = req.method === 'GET' ? taiDoanhThu(supabase, req.query || {}).catch((loi) => ({ loi })) : null;

        // Mọi thao tác ở đây (xem doanh thu, ẩn booth, sửa booth của giao dịch, xoá doanh thu) chỉ cho
        // admin đã đăng nhập. Mã 8686 viết cứng đã bỏ (2026-10-03).
        const admin = await requireActiveAdmin(req, res, supabase);
        if (!admin) return undefined;

        if (req.method === 'POST') {

            const action = String(req.body?.action || '').trim();
            if (action === 'hide_booth' || action === 'unhide_booth') {
                const deviceId = String(req.body?.device_id || req.body?.deviceId || '').trim();
                if (!deviceId) return json(res, 400, { error: 'Missing device_id' });
                const hidden = await datAnBooth(supabase, deviceId, action === 'hide_booth');
                return json(res, 200, { success: true, hidden_booths: hidden });
            }

            // Sửa booth của MỘT giao dịch (phiên chụp) khi kiosk gửi nhầm device_id — vd 2026-09-15
            // phòng 3 gửi mã máy của phòng 1. Chỉ đổi meta_data.device_id, giữ vết sửa để đối chiếu.
            if (action === 'fix_device') {
                const sessionId = String(req.body?.session_id || '').trim();
                const deviceId = String(req.body?.device_id || '').trim();
                if (!sessionId || !deviceId) return json(res, 400, { error: 'Missing session_id/device_id' });
                const { data: row, error: rErr } = await supabase
                    .from('photo_sessions').select('uuid, meta_data').eq('uuid', sessionId).maybeSingle();
                if (rErr) throw rErr;
                if (!row) return json(res, 404, { error: 'Session not found' });
                const meta = (row.meta_data && typeof row.meta_data === 'object') ? row.meta_data : {};
                const truoc = meta.device_id || null;
                const fixes = Array.isArray(meta.device_id_fixes) ? meta.device_id_fixes : [];
                fixes.push({ from: truoc, to: deviceId, at: new Date().toISOString() });
                const { error: uErr } = await supabase
                    .from('photo_sessions')
                    .update({ meta_data: { ...meta, device_id: deviceId, device_id_fixes: fixes } })
                    .eq('uuid', sessionId);
                if (uErr) throw uErr;
                return json(res, 200, { success: true, session_id: sessionId, from: truoc, to: deviceId });
            }

            // Hard reset: xóa THẬT toàn bộ dữ liệu liên quan (mã thanh toán, session,
            // giao dịch QR, upload mobile, ảnh/motion trong storage). Không thể khôi phục.
            // BẮT BUỘC action='reset' tường minh: trước đây POST thiếu action (kể cả gõ sai tên
            // action) là xoá sạch doanh thu — quá nguy hiểm khi endpoint này có thêm action khác.
            if (action !== 'reset') return json(res, 400, { error: 'Unknown action' });
            // Xoá vĩnh viễn -> bắt nhập lại mật khẩu đăng nhập của chính admin này.
            if (!(await verifyAccountPassword(supabase, admin.u, req.body?.password))) {
                return json(res, 403, { error: 'Sai mật khẩu.' });
            }
            console.warn(`Revenue HARD RESET by ${admin.u}`);
            const deleted = await hardResetRevenueData(supabase);
            const resetAt = await writeRevenueResetAt(supabase);
            await clearBoothReports(supabase);
            return json(res, 200, { success: true, reset_at: resetAt, deleted });
        }

        if (req.method !== 'GET') return methodNotAllowed(res);

        const kq = await duLieu;
        if (kq.loi) throw kq.loi;
        // Đo từng chặng để lần sau trang chậm thì mở DevTools > Network > Timing là biết chậm ở đâu.
        res.setHeader('Server-Timing', Object.entries(kq.moc).map(([k, v]) => `${k};dur=${v}`).join(', '));
        return json(res, 200, kq.body);
    } catch (error) {
        console.error('Revenue API failed:', error);
        return json(res, 500, { error: error.message || 'Revenue API failed' });
    }
}
