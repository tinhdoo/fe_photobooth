import { guiLenhMayAnh, hoiTrangThaiMayAnh } from './lenhMayAnh.js';
import { mayAnhSanSang } from './chotLuot.js';

// Mất hình liền chừng này mới báo "máy ảnh chưa sẵn sàng" (chặn thanh toán).
const HAN_MS = 10000;
// Lần đầu (máy ảnh đang thức dậy sau khi booth rảnh lâu: mở phiên, chờ hình, có khi phải nối lại một vòng) mất 7-15 s là bình
// thường: cho lâu hơn, trong lúc đó màn hình ghi "Đang chuẩn bị máy ảnh" chứ chưa gọi nhân viên.
const HAN_DAU_MS = 22000;

// null = đang chờ hình lần đầu, true = mất hình quá HAN_MS (lần đầu: HAN_DAU_MS), false = đã có hình. Chỉ false cho phép thanh toán.
// Đã có hình rồi thì một lần hỏi hỏng (live view khựng quá 1,8 s, /status trả chậm) KHÔNG quay về null: null cũng chặn
// thanh toán và đẩy khách đang mở QR / tiền mặt về màn chọn. Giữ false cho tới khi mất hình liền HAN_MS.
export function theoDoiCanon(capNhat) {
    const goc = 'http://localhost:5001';
    let huy = false;
    let henKiem;
    let henLoi;
    let lanBat = -Infinity;
    let daCoHinh = false;
    function choHinh() {
        capNhat(null);
        henLoi = setTimeout(() => capNhat(true), HAN_DAU_MS);
    }
    async function kiem() {
        const tt = await hoiTrangThaiMayAnh(goc, 1500);
        if (huy) return;
        const sanSang = mayAnhSanSang(tt);
        if (sanSang) {
            clearTimeout(henLoi);
            henLoi = undefined;
            daCoHinh = true;
            capNhat(false);
        } else {
            if (henLoi === undefined) {
                if (daCoHinh) henLoi = setTimeout(() => capNhat(true), HAN_MS);
                else choHinh();
            }
            if (performance.now() - lanBat >= 4000) {
                lanBat = performance.now();
                guiLenhMayAnh(goc + '/start-liveview');
            }
        }
        henKiem = setTimeout(kiem, sanSang ? 3000 : 750);
    }
    choHinh();
    kiem();
    return () => {
        huy = true;
        clearTimeout(henKiem);
        clearTimeout(henLoi);
    };
}
