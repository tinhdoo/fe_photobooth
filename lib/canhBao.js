// Cảnh báo sự cố booth về điện thoại (Telegram): mất kết nối, sắp hết giấy, máy in lỗi, mất máy ảnh.
//
// Nguyên tắc: THÀ BÁO CHẬM CÒN HƠN BÁO NHẦM. Mỗi sự cố báo đúng một lần, hết sự cố báo một lần.
//   - Chỉ báo mất kết nối / máy in / máy ảnh TRONG giờ mở cửa (bớt 15 phút mỗi đầu: lúc nhân viên đang mở, đang dọn).
//   - Kiosk tới 0.0.47 tự ngừng nhịp tim sau 1 giờ không ai chạm: im kiểu đó không phân biệt được với mất kết nối -> không báo.
//   - Không ai kiểm một lúc (cloud sập, cả quán mất mạng) rồi có booth sống lại và kiểm: đếm lại từ đầu, kẻo nó kéo theo cảnh báo
//     sai cho các booth chưa kịp gửi nhịp tim. Bộ hẹn giờ thì không đếm lại: nó chạy được mà mọi booth im tức là im thật.
const PHUT = 60000;
const VN = 7 * 60 * PHUT;
const IM_MS = 10 * PHUT;          // im lặng chừng này mới coi là mất kết nối
const DUT_MS = 8 * PHUT;          // lần kiểm trước cách đây quá mức này = việc kiểm bị đứt quãng
const DUT_LICH_MS = 45 * PHUT;    // riêng bộ hẹn giờ của Vercel: gói miễn phí 15 phút một lần, lệch tới 15 phút
const LOI_LIEN_MS = 3 * PHUT;     // máy in / máy ảnh lỗi liền chừng này mới báo
const TUOI_TT_MS = 3 * PHUT;      // tình trạng máy phải đi cùng nhịp tim gần nhất
const NGHI_MS = 55 * PHUT;        // kiosk cũ tự nghỉ sau 60 phút không ai chạm
const DEM_GIO = 15;               // phút, đệm hai đầu giờ mở cửa
const GIAY_GAN_HET = 10;
const GIAY_THAY_CUON = 30;        // vượt ngưỡng thêm chừng này = đã thay cuộn

export const MAC_DINH = { gio_mo: '09:00', gio_dong: '22:00', giay: 50 };

const laGio = (s) => typeof s === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(s);
const laObject = (o) => Boolean(o) && typeof o === 'object' && !Array.isArray(o);
// Mã máy tới từ nhịp tim không đăng nhập, có thể là "__proto__", "constructor"...: chỉ đọc khoá của chính nó.
export const cuaMay = (bang, id) => (laObject(bang) && Object.hasOwn(bang, id) ? bang[id] : undefined);

export function docCaiDat(config) {
    const c = laObject(config) ? config : {};
    return {
        gio_mo: laGio(c.gio_mo) ? c.gio_mo : MAC_DINH.gio_mo,
        gio_dong: laGio(c.gio_dong) ? c.gio_dong : MAC_DINH.gio_dong,
        giay: Number.isInteger(c.giay) && c.giay >= 0 && c.giay <= 1000 ? c.giay : MAC_DINH.giay,
        theo_doi: laObject(c.theo_doi) ? c.theo_doi : {},
        chats: Array.isArray(c.chats) ? c.chats.filter((x) => x?.id) : [],
        noi: laObject(c.noi) ? c.noi : null,
    };
}

// Chưa chọn thì theo dõi máy có báo số giấy (booth thật, có máy in); máy chạy thử không có máy in thì thôi.
export const duocTheoDoi = (caiDat, may) => (typeof cuaMay(caiDat.theo_doi, may.id) === 'boolean' ? caiDat.theo_doi[may.id] : Boolean(may.giay));

// ---------------------------------------------------------------- giờ Việt Nam
const phutTrongNgay = (ms) => Math.floor(((ms + VN) % 86400000) / PHUT);
const phutCua = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3));
const trongKhoang = (m, a, b) => (a < b ? m >= a && m < b : m >= a || m < b);
const trongGioTheoDoi = (ms, cd) => cd.gio_mo === cd.gio_dong || trongKhoang(phutTrongNgay(ms), (phutCua(cd.gio_mo) + DEM_GIO) % 1440, (phutCua(cd.gio_dong) - DEM_GIO + 1440) % 1440);
// Lúc bắt đầu buổi mở cửa đang diễn ra (quán mở qua nửa đêm thì có thể là tối hôm trước).
function dauBuoi(ms, cd) {
    const dauNgay = Math.floor((ms + VN) / 86400000) * 86400000 - VN;
    const mo = phutCua(cd.gio_mo);
    return dauNgay + mo * PHUT - (phutTrongNgay(ms) < mo ? 86400000 : 0);
}
const chuGio = (ms) => new Date(ms + VN).toISOString().slice(11, 16);
const chuNgay = (ms) => new Date(ms + VN).toISOString().slice(5, 10).split('-').reverse().join('/');
export function chuKhoang(ms) {
    const p = Math.max(1, Math.round(ms / PHUT));
    if (p < 60) return `${p} phút`;
    return `${Math.floor(p / 60)} giờ${p % 60 ? ` ${p % 60} phút` : ''}`;
}

// Tình trạng kiosk gửi kèm nhịp tim (booth >= 0.0.48), chỉ khi nó đi cùng nhịp tim gần nhất.
export const tinhTrangMoi = (may) => (may.booth && Math.abs((may.booth.luc || 0) - may.luc) <= TUOI_TT_MS ? may.booth : null);
// Cần biết lượt chụp gần nhất mới phân biệt được "đang nghỉ" với "mất kết nối".
export const canLuotCuoi = (may, cu, bayGio) => bayGio - may.luc >= IM_MS && !tinhTrangMoi(may) && !cu?.mat && !(cu?.nghi && cu.luc === may.luc);

/**
 * Một lần kiểm. `may` = các máy ĐƯỢC THEO DÕI: { id, ten, luc (ms nhịp tim gần nhất), giay: {con_lai}|null,
 * booth: {nghi, may_in, may_anh, luc}|null, luotCuoi (ms) }. theoLich: bộ hẹn giờ gọi, không phải nhịp tim của booth.
 * Trả { tt: trạng thái mới, tin: [câu cần gửi] }.
 */
export function tinhCanhBao({ bayGio, caiDat, tt, may, theoLich = false }) {
    const cuTt = laObject(tt) ? tt : {};
    const dut = !cuTt.kiem_luc || bayGio - cuTt.kiem_luc > (theoLich ? DUT_LICH_MS : DUT_MS);
    const mocSong = dut ? bayGio : (cuTt.moc_song || bayGio);
    const trongGio = trongGioTheoDoi(bayGio, caiDat);
    const tin = [];
    const moiMay = []; // [mã, trạng thái]

    for (const m of may) {
        const cu = cuaMay(cuTt.may, m.id) || {};
        const moi = { luc: m.luc, chay_tu: cu.luc && m.luc - cu.luc > 5 * PHUT ? m.luc : (cu.chay_tu || 0) };
        const booth = tinhTrangMoi(m);

        // --- mất kết nối
        if (cu.mat) {
            if (m.luc > cu.mat.tu && bayGio - m.luc <= TUOI_TT_MS) {
                if (trongGio && cu.mat.bao >= dauBuoi(bayGio, caiDat)) tin.push(`🟢 ${m.ten} đã kết nối lại (mất ${chuKhoang(m.luc - cu.mat.tu)})`);
            } else moi.mat = cu.mat;
        } else if (bayGio - Math.max(m.luc, mocSong) >= IM_MS) {
            const coTheNghi = !booth && m.luc - Math.max(moi.chay_tu, m.luotCuoi || 0) >= NGHI_MS;
            if (coTheNghi) moi.nghi = true;
            else if (trongGio) {
                moi.mat = { tu: m.luc, bao: bayGio };
                tin.push(m.luc < dauBuoi(bayGio, caiDat)
                    ? `🔴 ${m.ten} chưa mở máy (lần cuối ${chuGio(m.luc)} ${chuNgay(m.luc)})`
                    : `🔴 ${m.ten} mất kết nối từ ${chuGio(m.luc)}`);
            }
        }

        // --- giấy (giờ nào cũng báo: giấy chỉ giảm khi đang có khách in)
        const conLai = m.giay?.con_lai;
        moi.giay = cu.giay || 0;
        if (Number.isInteger(conLai)) {
            const muc = conLai <= Math.min(GIAY_GAN_HET, caiDat.giay) ? 2 : conLai <= caiDat.giay ? 1 : 0;
            if (muc > moi.giay) {
                tin.push(`🟡 ${m.ten} ${muc === 2 ? 'gần hết giấy' : 'sắp hết giấy'}: còn ${conLai} tấm`);
                moi.giay = muc;
            } else if (conLai > caiDat.giay + GIAY_THAY_CUON) moi.giay = 0;
        }

        // --- máy in, máy ảnh: '' = tốt, chuỗi = lỗi, không có khoá = không biết (giữ nguyên)
        for (const [khoa, loi, het] of [
            ['may_in', (l) => `🔴 ${m.ten}: máy in lỗi (${l})`, `🟢 ${m.ten}: máy in hoạt động lại`],
            ['may_anh', () => `🔴 ${m.ten}: mất máy ảnh`, `🟢 ${m.ten}: máy ảnh kết nối lại`],
        ]) {
            const l = booth?.[khoa];
            const truoc = cu[khoa];
            if (typeof l !== 'string') { if (truoc) moi[khoa] = truoc; continue; }
            if (!l) { if (truoc?.bao && trongGio) tin.push(het); continue; }
            moi[khoa] = { ...(truoc || { tu: bayGio }) };
            if (!moi[khoa].bao && trongGio && bayGio - moi[khoa].tu >= LOI_LIEN_MS) {
                moi[khoa].bao = bayGio;
                tin.push(loi(l));
            }
        }
        moiMay.push([m.id, moi]);
    }
    return { tt: { ...cuTt, kiem_luc: bayGio, moc_song: mocSong, may: Object.fromEntries(moiMay) }, tin };
}
