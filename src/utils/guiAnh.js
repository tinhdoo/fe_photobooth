// Tải file của lượt lên cloud. Vercel chặn mỗi lần gửi trên ~4,5 MB: ảnh Canon 24 MP lật gương (JPEG 95%) thường 3-7 MB nên
// trước 0.0.46 nhiều ảnh lẻ tải không lên, album của khách hiện ảnh vỡ. Ảnh to hơn thì nén lại cho vừa rồi mới gửi (bản in
// không đụng tới, chỉ bản trên album); lỗi mạng thì thử lại.
export const GIOI_HAN_TAI_LEN = 4 * 1000 * 1000;
const CHO_THU_LAI_MS = [2000, 6000];

let worker = null;
let soViec = 0;
const dangCho = new Map();
function layWorker() {
    if (worker) return worker;
    worker = new Worker(new URL('./nenAnh.worker.js', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data }) => {
        const viec = dangCho.get(data.id);
        if (!viec) return;
        dangCho.delete(data.id);
        clearTimeout(viec.hen);
        if (data.loi) viec.reject(new Error(data.loi));
        else viec.resolve(data.blob);
    };
    worker.onerror = () => {
        try { worker.terminate(); } catch { /* bỏ qua */ }
        worker = null;
        dangCho.forEach((v) => { clearTimeout(v.hen); v.reject(new Error('Bộ nén ảnh hỏng')); });
        dangCho.clear();
    };
    return worker;
}

/** Ảnh lớn hơn giới hạn -> bản JPEG nhỏ hơn. Video, ảnh đã vừa, hoặc nén không được -> trả nguyên. */
export async function vuaGioiHan(blob, toiDa = GIOI_HAN_TAI_LEN) {
    if (!blob || blob.size <= toiDa || !String(blob.type || 'image/jpeg').startsWith('image/')) return blob;
    try {
        const nho = await new Promise((resolve, reject) => {
            soViec += 1;
            const id = soViec;
            const hen = setTimeout(() => { dangCho.delete(id); reject(new Error('Nén ảnh quá giờ')); }, 60000); // máy booth yếu, hai ảnh xếp hàng
            dangCho.set(id, { resolve, reject, hen });
            layWorker().postMessage({ id, blob, toiDa });
        });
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
