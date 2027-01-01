// Trang Tích điểm (/admin/tich-diem, cloud). Nhân viên: tra SĐT, nhập dấu từ thẻ giấy; khách đặt PIN (hoặc đổi khi quên) ngay trên máy này.
// Admin: thêm công tắc bật trên booth + hoạt động gần đây. Logic ở lib/tichDiem.js (api/codes td-*).
import { useEffect, useState } from 'react';
import axios from 'axios';
import { Loader2, Search, KeyRound, Save, X } from 'lucide-react';
import { authHeader, isStaffRole } from '../../utils/auth';
import { errorMessage } from '../../utils/errorMessage';
import TheMeo from './TheMeo';
import DatPin from './DatPin';
import { hienSdt } from './BanPhim';

const NHAN_LOAI = {
    cong: 'Cộng dấu (lượt chụp)',
    doi: 'Đổi voucher',
    het_han: 'Hết hạn 6 tháng',
    nv_sua: 'Nhân viên sửa dấu',
    nv_pin: 'Nhân viên xoá PIN',
    nv_dat_pin: 'Đặt PIN tại quầy',
};
const ngayGio = (iso) => (iso ? new Date(iso).toLocaleString('vi-VN', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' }) : '--');

const DongNhatKy = ({ r, coSdt }) => (
    <li className="flex items-center justify-between gap-3 py-2.5 text-sm">
        <div className="min-w-0">
            <p className="truncate font-bold text-[#1a1a2e]">
                {NHAN_LOAI[r.kind] || r.kind}
                {r.kind === 'doi' && r.value ? ` ${Number(r.value) / 1000}K` : ''}
            </p>
            <p className="truncate text-xs text-gray-400">
                {coSdt ? `${r.phone} · ` : ''}{ngayGio(r.created_at)}{r.actor ? ` · ${r.actor}` : ''}{r.note && r.kind.startsWith('nv') ? ` · ${r.note}` : ''}
            </p>
        </div>
        <span className="shrink-0 font-mono text-sm font-bold text-gray-600">{r.stamps_truoc ?? '–'} → {r.stamps_sau ?? '–'}</span>
    </li>
);

const TichDiemPage = () => {
    const laAdmin = !isStaffRole();
    const [sdt, setSdt] = useState('');
    const [the, setThe] = useState(null);
    const [dangTai, setDangTai] = useState(false);
    const [loi, setLoi] = useState('');
    const [dauMoi, setDauMoi] = useState(null);
    const [ghiChu, setGhiChu] = useState('');
    const [datPin, setDatPin] = useState(false);
    const [bat, setBat] = useState(null);
    const [tongQuan, setTongQuan] = useState(null);

    useEffect(() => {
        if (!laAdmin) return;
        axios.get('/api/config').then((res) => setBat(String(res.data?.tich_diem_bat) === 'true')).catch(() => setBat(false));
        axios.post('/api/codes', { action: 'td-tong' }, { headers: authHeader() })
            .then((res) => setTongQuan(res.data))
            .catch((e) => setTongQuan({ loi: errorMessage(e, 'Không tải được.') }));
    }, [laAdmin]);

    const goi = async (body) => {
        setDangTai(true);
        setLoi('');
        try {
            const res = await axios.post('/api/codes', body, { headers: authHeader() });
            setThe(res.data);
            setDauMoi(res.data.dau);
            return res.data;
        } catch (e) {
            setLoi(errorMessage(e, 'Có lỗi, thử lại.'));
            return null;
        } finally {
            setDangTai(false);
        }
    };

    const tra = (e) => {
        e?.preventDefault();
        if (sdt.replace(/\D/g, '').length < 10) { setLoi('Nhập đủ 10 số.'); return; }
        goi({ action: 'td-nv-xem', phone: sdt });
    };
    const luuDau = async () => {
        const d = await goi({ action: 'td-nv-sua', phone: the.sdt, dau: dauMoi, ghi_chu: ghiChu });
        if (!d) return;
        setGhiChu('');
        if (!d.co_pin && d.dau > 0) setDatPin(true); // khách đang đứng ở quầy: đặt luôn, kẻo ai biết số cũng đặt PIN trước được
    };
    const luuPin = async (pin) => {
        if (await goi({ action: 'td-nv-pin', phone: the.sdt, pin_moi: pin })) setDatPin(false);
    };
    const doiBat = async () => {
        const moi = !bat;
        try {
            await axios.post('/api/config', { tich_diem_bat: moi ? 'true' : 'false' }, { headers: authHeader() });
            setBat(moi);
        } catch (e) {
            setLoi(errorMessage(e, 'Không lưu được.'));
        }
    };

    return (
        <div className="animate-fadeIn mx-auto w-full max-w-xl">
            <h1 className="mb-4 text-2xl font-bold tracking-tight text-[#1a1a2e]">Tích điểm</h1>

            {laAdmin && (
                <div className="mb-4 flex items-center justify-between rounded-2xl bg-white p-4 shadow-sm ring-1 ring-gray-100">
                    <div>
                        <p className="font-bold text-[#1a1a2e]">Bật trên booth</p>
                        {tongQuan?.so_the != null && <p className="text-xs text-gray-400">{tongQuan.so_the} thẻ</p>}
                    </div>
                    <button
                        type="button"
                        disabled={bat == null}
                        onClick={doiBat}
                        className={`relative h-8 w-14 rounded-full transition-colors ${bat ? 'bg-[#e63946]' : 'bg-gray-300'}`}
                        aria-label="Bật tích điểm trên booth"
                    >
                        <span className={`absolute top-1 h-6 w-6 rounded-full bg-white shadow transition-all ${bat ? 'left-7' : 'left-1'}`} />
                    </button>
                </div>
            )}

            <form onSubmit={tra} className="mb-4 flex gap-2">
                <input
                    type="tel"
                    inputMode="numeric"
                    value={sdt}
                    onChange={(e) => setSdt(e.target.value)}
                    placeholder="Số điện thoại"
                    className="min-w-0 flex-1 rounded-2xl border border-gray-200 bg-white px-4 py-3 text-lg font-semibold outline-none focus:border-[#e63946]"
                />
                <button type="submit" disabled={dangTai} className="flex items-center gap-2 rounded-2xl bg-[#1a1a2e] px-5 font-bold text-white disabled:opacity-50">
                    {dangTai ? <Loader2 size={18} className="animate-spin" /> : <Search size={18} />} Tra
                </button>
            </form>
            {loi && <p className="mb-4 rounded-xl bg-red-50 px-4 py-3 text-sm font-semibold text-red-600">{loi}</p>}

            {the && (
                <div className="mb-6 space-y-4 rounded-3xl bg-white p-5 shadow-sm ring-1 ring-gray-100">
                    <div className="flex items-center justify-between gap-3">
                        <div className="min-w-0">
                            <p className="text-lg font-bold text-[#1a1a2e]">{the.sdt}</p>
                            <p className="text-xs text-gray-400">
                                {the.co_the ? `${the.dau}/10 dấu · ${the.co_pin ? 'PIN đã đặt' : 'chưa có PIN'} · dấu cuối ${ngayGio(the.dau_cuoi_luc)}` : 'Chưa có thẻ'}
                            </p>
                        </div>
                        {the.co_the && (
                            <button
                                type="button"
                                onClick={() => setDatPin(true)}
                                className={`flex shrink-0 items-center gap-1.5 rounded-xl px-3 py-2 text-sm font-bold ${the.co_pin ? 'bg-gray-100 text-gray-600' : 'bg-amber-100 text-amber-800'}`}
                            >
                                <KeyRound size={16} /> {the.co_pin ? 'Đổi PIN' : 'Đặt PIN'}
                            </button>
                        )}
                    </div>
                    <div className="flex justify-center"><TheMeo dau={the.dau} nho /></div>

                    <div className="space-y-2">
                        <div className="grid grid-cols-11 gap-1">
                            {Array.from({ length: 11 }, (_, i) => (
                                <button
                                    key={i}
                                    type="button"
                                    onClick={() => setDauMoi(i)}
                                    className={`rounded-lg py-2 text-sm font-bold ${dauMoi === i ? 'bg-[#e63946] text-white' : 'bg-gray-100 text-gray-600'}`}
                                >
                                    {i}
                                </button>
                            ))}
                        </div>
                        <div className="flex gap-2">
                            <input
                                value={ghiChu}
                                onChange={(e) => setGhiChu(e.target.value)}
                                placeholder="Ghi chú (vd: thẻ giấy)"
                                className="min-w-0 flex-1 rounded-xl border border-gray-200 px-3 py-2 text-sm outline-none focus:border-[#e63946]"
                            />
                            <button
                                type="button"
                                disabled={dangTai || dauMoi === the.dau}
                                onClick={luuDau}
                                className="flex items-center gap-1.5 rounded-xl bg-[#e63946] px-4 text-sm font-bold text-white disabled:opacity-40"
                            >
                                <Save size={16} /> {the.dau && dauMoi !== the.dau ? `Sửa ${the.dau} → ${dauMoi}` : `Lưu ${dauMoi} dấu`}
                            </button>
                        </div>
                    </div>

                    {the.nhat_ky?.length > 0 && (
                        <ul className="divide-y divide-gray-100 border-t border-gray-100">
                            {the.nhat_ky.map((r) => <DongNhatKy key={r.id} r={r} />)}
                        </ul>
                    )}
                </div>
            )}

            {datPin && the && (
                <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-4">
                    <div className="relative flex max-h-full w-full max-w-md flex-col items-center gap-3 overflow-y-auto rounded-3xl bg-white px-5 pb-6 pt-12 shadow-2xl">
                        <button type="button" onClick={() => { setDatPin(false); setLoi(''); }} className="absolute right-3 top-3 rounded-full bg-gray-100 p-2 text-gray-600" aria-label="Đóng">
                            <X size={20} />
                        </button>
                        {loi && <p className="text-center text-sm font-bold text-red-600">{loi}</p>}
                        <DatPin sdtAn={hienSdt(the.sdt)} mau="#7B5E43" dangGui={dangTai} onXong={luuPin} />
                    </div>
                </div>
            )}

            {laAdmin && tongQuan && (
                <div className="rounded-3xl bg-white p-5 shadow-sm ring-1 ring-gray-100">
                    <p className="mb-2 font-bold text-[#1a1a2e]">Gần đây</p>
                    {tongQuan.loi ? (
                        <p className="text-sm text-red-600">{tongQuan.loi}</p>
                    ) : tongQuan.nhat_ky?.length ? (
                        <ul className="divide-y divide-gray-100">
                            {tongQuan.nhat_ky.map((r) => <DongNhatKy key={r.id} r={r} coSdt />)}
                        </ul>
                    ) : (
                        <p className="text-sm text-gray-400">Chưa có hoạt động.</p>
                    )}
                </div>
            )}
        </div>
    );
};

export default TichDiemPage;
