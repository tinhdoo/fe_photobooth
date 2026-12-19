// Bản ghi DOANH THU của lượt chụp / ảnh thẻ CHỜ GỬI, giữ trong localStorage. Ảnh đã in nhưng lưu cloud lỗi (mất mạng,
// tải ảnh album hỏng) mà nhân viên bấm Kết thúc / booth tự về trang chủ thì trước đây lượt biến mất khỏi Doanh thu dù
// khách đã trả tiền. Giờ cất bản ghi tối thiểu (không ảnh) TRƯỚC khi tải ảnh; lưu xong thì xoá; còn sót thì gửi bù lúc
// mở app. Cloud chỉ điền phần còn trống khi trùng mã lượt (api/sessions saveSession) nên gửi bù không ghi đè ảnh đã có.
import axios from 'axios';
import { API_URL, CLOUD_API_URL } from '../config/api';
import { maLuotDangDo } from './luotDangDo.js';

const KHO = 'LUOT_CHO_GHI';
const docKho = () => {
    try {
        const v = JSON.parse(localStorage.getItem(KHO) || '{}');
        return v && typeof v === 'object' ? v : {};
    } catch {
        return {};
    }
};
const ghiKho = (kho) => {
    try {
        localStorage.setItem(KHO, JSON.stringify(kho));
    } catch {
        // đầy / bị chặn: bỏ qua, luồng lưu thường vẫn chạy
    }
};

/** Cất bản ghi lượt (body POST /api/sessions, không ảnh) trước khi lưu lên cloud. */
export function catLuotCho(maLuot, body) {
    if (!maLuot || !body) return;
    const kho = docKho();
    kho[maLuot] = { body: { ...body, session_id: maLuot, composite_url: null, photos: [] }, luc: Date.now() };
    ghiKho(kho);
}

/** Lượt đã lưu lên cloud thành công -> bỏ khỏi kho. */
export function xoaLuotCho(maLuot) {
    const kho = docKho();
    if (!kho[maLuot]) return;
    delete kho[maLuot];
    ghiKho(kho);
}

/** Gửi bù các lượt còn kẹt từ lần chạy trước (gọi khi mở app). Bỏ bản ghi quá 30 ngày hoặc bị cloud từ chối hẳn. */
export async function guiLaiLuotConKet() {
    const coSo = CLOUD_API_URL || API_URL;
    const cu = Date.now() - 30 * 24 * 3600 * 1000;
    for (const [ma, muc] of Object.entries(docKho())) {
        if (!muc?.body || (muc.luc || 0) < cu) { xoaLuotCho(ma); continue; }
        // Lượt khách ĐANG chụp (trang vừa tải lại giữa chừng): màn in sẽ lưu bản đầy đủ. Gửi bản dự phòng trước là album mất
        // khung và vị trí ảnh.
        if (ma === maLuotDangDo()) continue;
        try {
            // chup_luc: mất mạng hôm nay, hôm sau gửi bù vẫn tính vào ngày khách chụp.
            await axios.post(`${coSo}/api/sessions`, { ...muc.body, chup_luc: muc.luc }, { timeout: 20000 });
            xoaLuotCho(ma);
            console.log('[KhoDoanhThu] đã gửi bù doanh thu lượt', ma);
        } catch (e) {
            if (e?.response?.status === 400) {
                xoaLuotCho(ma);
                console.error('[KhoDoanhThu] cloud từ chối bản ghi lượt, bỏ:', ma, e.response?.data);
                continue;
            }
            console.warn('[KhoDoanhThu] gửi bù chưa được, để lần sau:', ma, e?.message);
        }
    }
}
