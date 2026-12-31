// Tải file của lượt lên cloud. Vercel chặn mỗi lần gửi trên ~4,5 MB: ảnh Canon 24 MP lật gương (JPEG 95%) thường 3-7 MB nên
// trước 0.0.46 nhiều ảnh lẻ tải không lên, album của khách hiện ảnh vỡ. Ảnh to hơn thì nén lại cho vừa rồi mới gửi (bản in
// không đụng tới, chỉ bản trên album); lỗi mạng thì thử lại.
import { taoGoi } from './goiWorker.js';

export const GIOI_HAN_TAI_LEN = 4 * 1000 * 1000;
const CHO_THU_LAI_MS = [2000, 6000];

const nenVua = taoGoi(() => new Worker(new URL('./nenAnh.worker.js', import.meta.url), { type: 'module' }), 60000); // máy booth yếu, hai ảnh xếp hàng

/** Ảnh lớn hơn giới hạn -> bản JPEG nhỏ hơn. Video, ảnh đã vừa, hoặc nén không được -> trả nguyên. */
export async function vuaGioiHan(blob, toiDa = GIOI_HAN_TAI_LEN) {
    if (!blob || blob.size <= toiDa || !String(blob.type || 'image/jpeg').startsWith('image/')) return blob;
    try {
        const { blob: nho } = await nenVua({ blob, toiDa });
        return nho || blob;
    } catch (e) {
        console.warn('[guiAnh] nén ảnh không được, gửi bản gốc:', e?.message || e);
        return blob;
    }
}

const ngu = (ms) => new Promise((ok) => setTimeout(ok, ms));

// Khách đã bấm Về trang chủ: việc đang tải dở được chờ cho xong, lỗi thì chỉ thử lại ĐÚNG MỘT lần sau 1 s (mạng chớp một nhịp không
// được làm mất ảnh), và hai file liền không gửi được thì thôi hẳn (mất mạng thật). Không có cái này thì mạng quán vừa rớt là màn
// "Đang lưu ảnh..." giữ booth 40-90 giây dù máy không hỏng gì.
let voVe = false;
let hongKhiVe = 0;
let baoVe;
const choVe = new Promise((ok) => { baoVe = ok; });
export const baoDangVe = () => { voVe = true; baoVe(); };
export const dangVe = () => voVe;

/** Gọi `gui()` tới khi được, tối đa 3 lần. File bị từ chối hẳn (413, 415, 4xx) thì không thử lại. `hanMs`: đã lâu hơn chừng
 *  này thì thôi, báo lỗi luôn (khách đang đứng chờ QR). */
export async function thuLai(gui, { cho = CHO_THU_LAI_MS, hanMs = Infinity } = {}) {
    const batDau = Date.now();
    let lanCuoi = false;
    for (let lan = 0; ; lan += 1) {
        try {
            const kq = await gui();
            hongKhiVe = 0;
            return kq;
        } catch (e) {
            const ma = e?.response?.status || e?.status || 0;
            if (voVe && lanCuoi) hongKhiVe += 1;
            if (lanCuoi || lan >= cho.length || Date.now() - batDau > hanMs || (ma >= 400 && ma < 500 && ma !== 408 && ma !== 429)) throw e;
            if (!voVe) await Promise.race([ngu(cho[lan]), choVe]);
            if (voVe) {
                if (hongKhiVe >= 2) throw e;
                lanCuoi = true;
                await ngu(1000);
            }
        }
    }
}

const CHO_TAI_BU_MS = [10000, 20000, 30000, 60000, 60000, 60000];
const VE_TAI_BU_MS = 10000;

/**
 * Tải ảnh lẻ / video của album ở nền rồi gắn vào lượt. Còn thiếu (mạng rớt lâu hơn mấy lần thử của `thuLai`) thì chờ rồi tải
 * tiếp phần thiếu, thưa dần. Trước đây hết ba lần thử là thôi: mạng rớt 10-30 s đúng lúc in xong, album của khách thiếu ảnh mãi.
 *  - taiThieu(): tải các ô còn thiếu   - conThieu(): còn ô nào thiếu   - gui(): gắn phần đã có vào lượt trên cloud
 *  - dau(): dấu vết của phần đã tải, để chỉ gửi khi có gì mới
 * Trả false = có ảnh đã lên cloud mà chưa gắn được vào album (resetSession gửi lại lần cuối).
 */
export async function taiDuAlbum({ taiThieu, conThieu, gui, dau, cho = CHO_TAI_BU_MS }) {
    let daGui = null;
    const thuGui = async () => {
        const nay = dau();
        if (nay === daGui) return;
        try { await gui(); daGui = nay; } catch (e) { console.error('Gắn ảnh vào album không được:', e?.message || e); }
    };
    await taiThieu();
    await thuGui();
    for (const ms of cho) {
        if (!conThieu() && dau() === daGui) break;
        if (!voVe) await Promise.race([ngu(ms), choVe]);
        if (voVe) { // khách về: thử phần thiếu một lần ngắn rồi thôi, không giữ booth
            if (conThieu()) await Promise.race([taiThieu(), ngu(VE_TAI_BU_MS)]);
            break;
        }
        if (conThieu()) await taiThieu();
        await thuGui();
    }
    return dau() === daGui;
}
