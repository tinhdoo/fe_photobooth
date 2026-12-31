import axios from 'axios';
import { CLOUD_API_URL } from '../config/api';
import { getDeviceId } from './deviceId';

// PIN nhân viên (mở "Quản lý máy" trên booth). Mặc định: `staff_pin` của backend tại máy. Admin đổi trên trang Cài đặt thì cấu hình
// có thêm `pin_nv` = "<dấu HMAC>:<số chữ số>": dấu không suy ngược ra PIN được nên booth hỏi cloud lần đầu, đúng thì nhớ dấu băm
// tại máy; từ đó kiểm ngay tại chỗ, mất mạng vẫn mở được.
const KHO = 'PIN_NV_DA_KIEM'; // { v: pin_nv đã kiểm, h: băm của PIN đúng }

const bam = async (chu) => {
    if (!globalThis.crypto?.subtle) return null;
    const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(chu));
    return Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, '0')).join('');
};
const docKho = () => {
    try { return JSON.parse(localStorage.getItem(KHO) || 'null'); } catch { return null; }
};
const khop = async (kho, pin) => !!kho?.h && kho.h === await bam(`${kho.v}:${pin}`);

/** Số chữ số của PIN đang dùng (gõ đủ là tự mở). */
export const soChuPin = (configs) => Number(String(configs?.pin_nv || '').split(':')[1]) || String(configs?.staff_pin || '').length || 4;

/** Trả { dung, loi? }. loi = câu báo riêng (bị khoá vì thử sai nhiều lần). */
export async function kiemPin(configs, pinNhap) {
    const pin = String(pinNhap || '');
    const dungTaiMay = pin === String(configs?.staff_pin || '');
    const v = String(configs?.pin_nv || '');
    if (!v || !CLOUD_API_URL) return { dung: dungTaiMay };
    const kho = docKho();
    if (kho?.v === v && kho.h) return { dung: await khop(kho, pin) };
    try {
        const { data } = await axios.post(`${CLOUD_API_URL}/api/config`, { action: 'kiem_pin', pin, device_id: getDeviceId() }, { timeout: 6000 });
        if (!data?.v) return { dung: dungTaiMay };
        if (data.dung) {
            const h = await bam(`${data.v}:${pin}`);
            try { if (h) localStorage.setItem(KHO, JSON.stringify({ v: data.v, h })); } catch { /* lần sau hỏi lại cloud */ }
        }
        return { dung: !!data.dung };
    } catch (e) {
        if (e.response?.status === 429) return { dung: false, loi: e.response.data?.error };
        // Mất mạng mà PIN vừa đổi, máy này chưa kiểm lần nào: nhận PIN cũ, đừng nhốt nhân viên ngoài màn Quản lý máy.
        return { dung: kho?.h ? await khop(kho, pin) : dungTaiMay };
    }
}
