import crypto from 'node:crypto';
import { Buffer } from 'node:buffer';
import { getSupabaseAdmin, json, methodNotAllowed } from '../lib/supabase.js';

function sameKey(provided, expected) {
    const a = Buffer.from(String(provided || ''));
    const b = Buffer.from(String(expected));
    return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// Chỉ giữ các trường cần đối soát. Bảng payments đang cho đọc công khai (policy anon trong
// supabase_schema.sql, để kiosk theo dõi đơn QR) -> KHÔNG lưu số dư tài khoản (accumulated), số tài
// khoản, nội dung chuyển khoản (thường có tên người gửi). Trước 2026-10-06 lưu nguyên payload SePay.
function pickTransfer(payload, amount) {
    return {
        id: payload?.id ?? null,
        gateway: payload?.gateway ?? null,
        transactionDate: payload?.transactionDate ?? null,
        transferType: payload?.transferType ?? null,
        transferAmount: amount,
        referenceCode: payload?.referenceCode ?? null,
    };
}

function getAuthToken(req) {
    const header = req.headers.authorization || req.headers.Authorization || '';
    const explicitHeader = req.headers['x-api-key'] || req.headers['sepay-api-key'];
    return String(explicitHeader || header)
        .replace(/^Apikey\s+/i, '')
        .replace(/^Bearer\s+/i, '')
        .trim();
}

// Mọi chuỗi giống mã đơn trong giao dịch, theo thứ tự ưu tiên. Không dừng ở chuỗi đầu: nội dung có tên quán
// ("TOMATOPHOTOBOOTH TOMA12345678") hay ngân hàng nối thêm số vào sau mã thì chuỗi đầu không phải mã đơn.
function extractTransferCodes(payload) {
    const prefix = process.env.SEPAY_PAYMENT_PREFIX || 'TOMA';
    const escapedPrefix = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const codePattern = new RegExp(`(?=(${escapedPrefix}(?:\\d{6,12}|[A-Z0-9]{7})))`, 'gi');
    const maDon8So = new RegExp(`^${escapedPrefix}\\d{8}`, 'i');
    const candidates = [
        payload?.code,
        payload?.payment_code,
        payload?.orderCode,
        payload?.content,
        payload?.description,
        payload?.transferContent,
        payload?.transfer_content,
        payload?.transactionContent,
        payload?.transaction_content,
        JSON.stringify(payload),
    ].filter(Boolean).map(String);

    const codes = new Set();
    for (const value of candidates) {
        for (const [, ma] of value.matchAll(codePattern)) {
            codes.add(ma.toUpperCase());
            const ngan = ma.match(maDon8So); // mã đơn hiện nay = tiền tố + 8 số (api/sepay-orders.js)
            if (ngan) codes.add(ngan[0].toUpperCase());
        }
    }

    return [...codes].slice(0, 20);
}

function toAmount(value) {
    if (typeof value === 'number') return value;
    if (typeof value !== 'string') return 0;

    const normalized = value.replace(/[^\d.-]/g, '');
    return Number(normalized || 0);
}

function extractAmount(payload) {
    return toAmount(
        payload?.transferAmount
        || payload?.transfer_amount
        || payload?.amount
        || payload?.amountIn
        || payload?.amount_in
        || payload?.money
        || payload?.creditAmount
        || payload?.credit_amount
        || 0
    );
}

// Cùng một giao dịch ngân hàng (SePay gửi lại khi chưa nhận được phản hồi).
const trungGiaoDich = (a, b) => (a?.id != null && b?.id != null
    ? String(a.id) === String(b.id)
    : !!a?.referenceCode && a.referenceCode === b?.referenceCode);

// Cộng một khoản chuyển vào đơn. MỌI khoản đều được giữ ở raw_payload.transfers:
//  - hai bạn chia đôi đơn 60k, mỗi người 30k -> đủ tổng thì đơn thành 'paid'. Trước 2026-12-18 so từng khoản với giá đơn nên
//    cả hai bị coi là chuyển thiếu, lượt không bao giờ chạy dù ngân hàng đã nhận đủ;
//  - đơn đã trả mà có người chuyển tiếp -> cộng vào số thực nhận, trang Doanh thu hiện tiền thừa để hoàn (trước bỏ qua).
// raw_payload.transfer.transferAmount = TỔNG đã nhận (booth, Doanh thu, api/codes đọc chỗ này), các trường khác là của khoản
// làm đơn đủ tiền. Ghi có điều kiện theo `lan`: hai webhook tới cùng lúc không đè mất khoản của nhau.
async function ghiGiaoDich(supabase, code, transfer, payload) {
    for (let lanThu = 0; lanThu < 8; lanThu += 1) {
        const { data: payment, error: findError } = await supabase
            .from('payments')
            .select('*')
            .eq('code', code)
            .maybeSingle();

        // Lỗi DB (mạng, Supabase quá tải) -> 500 để SePay coi là chưa giao được và gửi lại. Trước
        // 2026-10-06 mọi lỗi đều trả 200 "Payment not found" -> SePay thôi gửi, khách đã chuyển khoản mà
        // booth không bao giờ mở.
        if (findError) throw findError;
        if (!payment) return 'Payment not found';

        const raw = payment.raw_payload && typeof payment.raw_payload === 'object' ? payment.raw_payload : {};
        const { underpaid, ...conLai } = raw; // `underpaid` + `transfer`: cách ghi trước 2026-12-18
        const daCo = Array.isArray(raw.transfers) ? raw.transfers
            : [...(Array.isArray(underpaid) ? underpaid : []), raw.transfer].filter(Boolean);
        const daTra = payment.status === 'paid';
        if (daCo.some((t) => trungGiaoDich(t, transfer))) return daTra ? 'Already paid' : 'Transfer already recorded';
        // Không có mã giao dịch nào để phân biệt với lần gửi lại -> đơn đã trả thì không cộng thêm.
        if (daTra && transfer.id == null && !transfer.referenceCode) return 'Already paid';

        const transfers = [...daCo, transfer].slice(-20);
        const tong = transfers.reduce((n, t) => n + (Number(t?.transferAmount) || 0), 0);
        const du = daTra || tong >= Number(payment.amount || 0);
        const thayDoi = {
            raw_payload: {
                ...conLai,
                transfers,
                lan: (Number(raw.lan) || 0) + 1,
                ...(du ? { transfer: { ...(daTra && raw.transfer ? raw.transfer : transfer), transferAmount: tong } } : {}),
            },
        };
        if (du && !daTra) {
            thayDoi.status = 'paid';
            thayDoi.paid_at = new Date().toISOString();
            thayDoi.transaction_reference = payload?.referenceCode
                || payload?.transactionId
                || payload?.id
                || payload?.gatewayTransactionId
                || null;
        }

        let ghi = supabase.from('payments').update(thayDoi).eq('id', payment.id).eq('status', payment.status);
        ghi = raw.lan == null ? ghi.is('raw_payload->>lan', null) : ghi.eq('raw_payload->>lan', String(raw.lan));
        const { data: daGhi, error: updateError } = await ghi.select('id').maybeSingle();
        if (updateError) throw updateError;
        if (daGhi) {
            if (daTra) return 'Extra transfer recorded';
            return du ? 'Payment marked paid' : 'Transfer amount is lower than payment amount';
        }
        await new Promise((ok) => { setTimeout(ok, 20 + Math.floor(Math.random() * 60 * (lanThu + 1))); });
    }
    throw new Error('Payment is being updated'); // 500 -> SePay gửi lại
}

export default async function handler(req, res) {
    if (req.method !== 'POST') return methodNotAllowed(res);

    try {
        // Chưa đặt khoá thì TỪ CHỐI hết: trước đây thiếu SEPAY_API_KEY là bỏ qua kiểm tra -> ai cũng
        // gửi được webhook giả để đánh dấu đơn QR đã trả. Từ chối (503) thì SePay còn gửi lại sau khi
        // đặt khoá, không mất giao dịch.
        const expectedKey = process.env.SEPAY_API_KEY;
        if (!expectedKey) {
            console.error('Sepay webhook: chua dat SEPAY_API_KEY -> tu choi');
            return json(res, 503, { success: false, message: 'Webhook not configured' });
        }
        const provided = getAuthToken(req) || req.query?.key || req.body?.api_key;
        if (!sameKey(provided, expectedKey)) {
            return json(res, 401, { success: false, message: 'Unauthorized' });
        }

        const payload = req.body || {};
        // Chỉ tiền VÀO. SePay báo cả giao dịch chuyển ĐI (transferType 'out'): lệnh chuyển đi có nội dung
        // chứa mã đơn không được làm đơn thành "đã trả".
        const transferType = String(payload?.transferType || '').trim().toLowerCase();
        if (transferType && transferType !== 'in') {
            return json(res, 200, { success: true, message: 'Ignored non-incoming transfer' });
        }

        const codes = extractTransferCodes(payload);
        if (!codes.length) {
            return json(res, 200, { success: true, message: 'No payment code found' });
        }

        // SePay luôn gửi transferAmount. Không đọc được số tiền = payload lạ -> KHÔNG đánh dấu đã trả.
        // Trước 2026-10-06 thiếu số tiền thì bỏ qua bước so số tiền -> {"content":"TOMA<mã>"} là đủ.
        const transferAmount = extractAmount(payload);
        if (!Number.isFinite(transferAmount) || transferAmount <= 0) {
            console.warn(`Sepay webhook: ${codes[0]} khong co so tien chuyen -> bo qua`);
            return json(res, 200, { success: true, message: 'Missing transfer amount', code: codes[0] });
        }

        const transfer = pickTransfer(payload, transferAmount);
        const supabase = getSupabaseAdmin();
        let code = codes[0];
        if (codes.length > 1) {
            const { data: don, error: donLoi } = await supabase.from('payments').select('code').in('code', codes);
            if (donLoi) throw donLoi; // 500 -> SePay gửi lại
            code = codes.find((c) => (don || []).some((d) => d.code === c)) || code;
        }
        const kq = await ghiGiaoDich(supabase, code, transfer, payload);
        return json(res, 200, { success: true, message: kq, code });
    } catch (error) {
        console.error('Sepay webhook failed:', error);
        return json(res, 500, { success: false, message: error.message || 'Webhook failed' });
    }
}
