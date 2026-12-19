// inThem.js — IN THÊM ở màn Kết quả: khách tự chọn số tờ, tự trả tiền (Payment.jsx chế độ inThem), booth in lại
// đúng file in của lượt gốc rồi ghi lần in thêm thành MỘT GIAO DỊCH RIÊNG trên cloud (meta.loai = 'in_them').

import axios from 'axios';
import { API_URL, CLOUD_API_URL } from '../config/api';
import { getDeviceId } from './deviceId';
import { getCurrentPricing } from './pricing';
import { dangVe } from './guiAnh.js';

export const laDaiDoi = (printMode) => printMode === 'double_strip' || printMode === 'double_strip_horizontal';
// Cùng cách suy khổ in với Edit (printerCopies) và Payment (soToCan): lệch nhau là thu tiền một số tờ, in số khác.
const kieuIn = (layout) => layout?.printMode || (layout?.type === 'strip' ? 'double_strip' : 'grid_4x6');

/**
 * Các lựa chọn in thêm, cùng đơn vị với màn Chọn số lượng: dải đôi tính theo tấm (2 tấm / tờ), còn lại theo tờ.
 * Giá = "Giá bản in thêm" × số tờ (ảnh thẻ: "In thêm ảnh thẻ" nếu có), không tính lại giá gói.
 */
export function luaChonInThem(configs, layout, laTaiLen, giaLuot = null) {
    // giaLuot = giá đã chốt đầu lượt: lượt bắt đầu trong khung giờ vàng thì in thêm cũng theo giá đó.
    const gia = giaLuot || getCurrentPricing(configs);
    // Giá in thêm ảnh thẻ đã chốt đầu lượt (PrintQuantity); lượt cũ chưa có thì đọc cài đặt hiện hành.
    const giaThe = layout?.idPhoto
        ? (giaLuot?.id_photo_print_price !== undefined ? giaLuot.id_photo_print_price : parseInt(configs?.id_photo_print_price, 10) || 0)
        : 0;
    const moiTo = laTaiLen ? gia.mobile_print_price : giaThe || gia.print_price;
    const dai = laDaiDoi(kieuIn(layout));
    return [1, 2, 3, 4, 5].map((soTo) => ({ soLuong: dai ? soTo * 2 : soTo, soTo, soTien: moiTo * soTo }));
}

// 'Đang chờ máy in: Máy in hết giấy' (dev_be/app.py) -> 'Máy in hết giấy'.
export const lyDoCho = (job) => String(job?.error_message || '').replace(/^Đang chờ máy in:\s*/, '');

const ngu = (ms) => new Promise((ok) => setTimeout(ok, ms));

// Backend chỉ báo 'sent' khi MỌI tờ đã in xong (~12-15 s/tờ), lại còn phải chờ lượt gốc in nốt. Trước 0.0.46 chờ cố định 25 s:
// in thêm từ 2 tờ là khách vừa trả tiền đã thấy "Chưa xác nhận được lệnh in" dù máy đang in bình thường.
export const hanChoIn = (soTo) => 120000 + 30000 * Math.max(1, Number(soTo) || 1);

/**
 * Dùng lại cùng mã khi kiểm tra lệnh. Chỉ 'sent' xác nhận đã gửi.
 * Hết hạn chờ không đồng nghĩa lệnh thất bại hay đã in ra giấy.
 * `baoCho(lyDo)`: máy in chưa in được (hết giấy, mở nắp...) nên lệnh đang chờ; '' = đang in bình thường.
 * `chiGui`: trả về ngay khi backend đã NHẬN lệnh (màn Kết quả tự theo dõi tiếp bằng hoiLenhIn).
 */
export async function guiLenhInThem({ maInGoc, soTo, maLan, jobIdCu, baoCho, chiGui = false, choToiDa = hanChoIn(soTo) }) {
    const res = jobIdCu ? { data: { job: { id: jobIdCu } } } : await axios.post(`${API_URL}/api/staff/sessions/${encodeURIComponent(maInGoc)}/reprint`, {
        copies: soTo,
        reason: 'extra',
        attempt_id: maLan,
    }, { timeout: 30000 });
    const jobId = res.data?.job?.id;
    if (res.data?.job?.status === 'sent') return res.data;
    if (!jobId) throw new Error('Không nhận được mã lệnh in. Vui lòng nhờ nhân viên kiểm tra.');
    if (chiGui && res.data.job.status !== 'failed') return res.data;
    const het = Date.now() + choToiDa;
    let job = res.data.job;
    for (;;) {
        if (job?.status === 'sent') return { ...res.data, job };
        if (job?.status === 'review' || job?.status === 'waiting') {
            const error = new Error('Vui lòng gọi nhân viên kiểm tra lệnh in và số tờ đã nhận.');
            error.pending = jobId;
            throw error;
        }
        if (job?.status === 'failed') {
            const e = new Error(job.error_message || 'Máy in báo lỗi');
            e.inHong = true;
            throw e;
        }
        if (job?.status === 'pending') baoCho?.(lyDoCho(job));
        const conLai = het - Date.now();
        if (conLai <= 0) break;
        await ngu(Math.min(2000, conLai));
        if (Date.now() >= het) break;
        try {
            const r = await axios.get(`${API_URL}/api/print/jobs`, { params: { id: jobId }, timeout: Math.max(1, Math.min(8000, het - Date.now())) });
            job = (Array.isArray(r.data) ? r.data : []).find((j) => j && j.id === jobId) || null;
        } catch {
            // hỏi trạng thái không được -> hỏi lại vòng sau
        }
    }
    const error = new Error('Chưa xác nhận được trạng thái lệnh in. Lệnh có thể vẫn đang chờ.');
    error.pending = jobId;
    throw error;
}

/** Trạng thái một lệnh in, null = chưa hỏi được. */
export async function hoiLenhIn(jobId) {
    try {
        const r = await axios.get(`${API_URL}/api/print/jobs`, { params: { id: jobId }, timeout: 8000 });
        return (Array.isArray(r.data) ? r.data : []).find((j) => j && j.id === jobId) || null;
    } catch {
        return null;
    }
}

// Bản ghi doanh thu in thêm CHỜ GỬI, giữ trong localStorage: trang tải lại (Về trang chủ chỉ chờ 15 s) hay cloud
// mất mạng cả buổi thì tiền khách đã trả vẫn lên Doanh thu ở lần mở sau. Cloud bỏ qua bản ghi trùng mã (upsert).
const KHO_CHO = 'IN_THEM_CHO_GHI';
const docKho = () => {
    try {
        const v = JSON.parse(localStorage.getItem(KHO_CHO) || '{}');
        return v && typeof v === 'object' ? v : {};
    } catch {
        return {};
    }
};
const ghiKho = (kho) => {
    try {
        localStorage.setItem(KHO_CHO, JSON.stringify(kho));
    } catch {
        // đầy / bị chặn: vẫn gửi thẳng như cũ
    }
};

async function guiMotBanGhi(muc, guiBu = false) {
    const coSo = CLOUD_API_URL || API_URL;
    // chup_luc: gửi BÙ hôm sau vẫn tính vào ngày khách trả tiền. Gửi ngay thì để giờ của cloud (đồng hồ booth có thể sai).
    await axios.post(`${coSo}/api/sessions`, guiBu ? { ...muc.body, chup_luc: muc.luc } : muc.body, { timeout: 20000 });
    const kho = docKho();
    delete kho[muc.body.session_id];
    ghiKho(kho);
    if (muc.payment_code_id) {
        axios.post(`${coSo}/api/codes`, { action: 'set-session', id: muc.payment_code_id, session_id: muc.body.session_id })
            .catch((e) => console.warn('Gắn mã với lần in thêm thất bại:', e));
    }
}

/** Ghi lần in thêm lên cloud (cất vào kho chờ trước, thử lại vài lần): trang Doanh thu thấy tiền khách vừa trả. */
export async function ghiLuotInThem({ maLan, maAlbum, sessionData, thanhToan, lua }) {
    const muc = {
        payment_code_id: thanhToan.payment_code_id || null,
        body: {
            layout_id: sessionData.layout?.id || 'strip_4',
            // Không gắn ảnh ghép của lượt gốc: dọn dẹp theo bản ghi này không được đụng tới file của lượt gốc.
            composite_url: null,
            photos: [],
            payment_method: thanhToan.payment_method,
            amount: thanhToan.amount,
            session_id: maLan,
            meta_data: {
                loai: 'in_them',
                in_them_cho: maAlbum || null,
                device_id: getDeviceId(),
                // Cùng nghĩa với lượt thường (Edit): print_quantity = số tấm khách chọn, printer_copies = số tờ in.
                print_quantity: lua.soLuong,
                printer_copies: lua.soTo,
                capture_mode: sessionData.captureMode || null,
                cash_inserted: thanhToan.cash_inserted || 0,
                cash_trace: thanhToan.cash_trace,
                payment_code: thanhToan.payment_code,
                payment_code_value: thanhToan.payment_code_value,
                payment_code_applied: thanhToan.payment_code_applied,
                sepay_order_code: thanhToan.sepay_order_code,
                sepay_order_codes: thanhToan.sepay_order_codes,
                qr_paid: thanhToan.qr_paid,
                tien_thua: thanhToan.tien_thua,
            },
        },
    };
    const kho = docKho();
    muc.luc = Date.now();
    kho[maLan] = muc;
    ghiKho(kho);
    let loi;
    for (let lan = 0; lan < 4; lan += 1) {
        try {
            await guiMotBanGhi(muc);
            return;
        } catch (e) {
            loi = e;
            if (dangVe()) break; // khách đã bấm về: bản ghi nằm trong kho, lần mở sau gửi bù
            await ngu(3000 * (lan + 1));
        }
    }
    throw loi;
}

/** Gửi nốt các bản ghi in thêm còn kẹt từ lần chạy trước (gọi khi mở app). Bỏ bản ghi quá 30 ngày. */
export async function guiLaiInThemConKet() {
    const kho = docKho();
    const cu = Date.now() - 30 * 24 * 3600 * 1000;
    for (const [ma, muc] of Object.entries(kho)) {
        if (!muc?.body || (muc.luc || 0) < cu) {
            const k = docKho();
            delete k[ma];
            ghiKho(k);
            continue;
        }
        try {
            await guiMotBanGhi(muc, true);
            console.log('[InThem] đã gửi bù doanh thu in thêm', ma);
        } catch (e) {
            if (e?.response?.status === 400) {
                // Cloud từ chối hẳn (dữ liệu sai) -> thử lại mãi cũng vậy.
                const k = docKho();
                delete k[ma];
                ghiKho(k);
                console.error('[InThem] cloud từ chối bản ghi in thêm, bỏ:', ma, e.response?.data);
                continue;
            }
            console.warn('[InThem] gửi bù doanh thu in thêm chưa được, để lần sau:', ma, e?.message);
        }
    }
}
