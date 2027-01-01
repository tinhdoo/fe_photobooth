import { useState } from 'react';
import { CalendarDays, Eye, EyeOff, Loader2 } from 'lucide-react';
import { gonHien, locKhung } from '../../../lib/khungHien';

// Hiện / ẩn / hẹn ngày cho các khung đang chọn ở trang Khung. Mở ra là trạng thái hiện tại (các khung khác nhau: "Luôn hiện").
const KIEU = [['hien', 'Luôn hiện', Eye], ['ngay', 'Theo ngày', CalendarDays], ['an', 'Ẩn', EyeOff]];

const HienKhung = ({ khung, tatCa, laAnhThe, luu, dong }) => {
    const [dau] = useState(() => {
        const ds = khung.map((k) => JSON.stringify(gonHien(k)));
        return ds.every((x) => x === ds[0]) ? gonHien(khung[0]) : {};
    });
    const [kieu, setKieu] = useState(() => (dau.an ? 'an' : dau.tu || dau.den ? 'ngay' : 'hien'));
    const [tu, setTu] = useState(dau.tu || '');
    const [den, setDen] = useState(dau.den || '');
    const [dangLuu, setDangLuu] = useState(false);
    const [loi, setLoi] = useState('');

    const moi = kieu === 'an' ? { an: true } : kieu === 'ngay' ? gonHien({ tu, den }) : {};
    const nguoc = kieu === 'ngay' && tu && den && tu > den;
    const duDuLieu = kieu !== 'ngay' || ((tu || den) && !nguoc);
    // Khách trả tiền xong mới tới màn chọn khung: không còn khung nào thì tấm in ra trống.
    const chon = new Set(khung.map((k) => k.id));
    const hetKhung = duDuLieu && !laAnhThe
        && locKhung(tatCa.filter((k) => k.has_config !== false), (k) => (chon.has(k.id) ? moi : gonHien(k))).length === 0;

    const bamLuu = async () => {
        setDangLuu(true);
        setLoi('');
        try {
            await luu(moi);
        } catch (err) {
            setLoi(err?.response?.data?.error || 'Chưa lưu được, thử lại.');
            setDangLuu(false);
        }
    };

    const oNgay = (nhan, giaTri, dat) => (
        <label className="block min-w-0">
            <span className="mb-1 block text-xs font-semibold text-gray-500">{nhan}</span>
            <input
                type="date"
                value={giaTri}
                onChange={(e) => { setLoi(''); dat(e.target.value); }}
                className="block h-11 w-full min-w-0 rounded-xl border border-gray-200 bg-gray-50 px-3 text-sm font-semibold text-[#1a1a2e] focus:border-[#e63946] focus:bg-white focus:outline-none"
            />
        </label>
    );

    return (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-4 backdrop-blur-[2px] animate-fadeIn" onClick={dong}>
            <div role="dialog" aria-modal="true" aria-label="Hiện hoặc ẩn khung" className="w-full max-w-sm rounded-2xl bg-white p-5 shadow-2xl" onClick={(e) => e.stopPropagation()}>
                <h3 className="truncate text-lg font-bold text-[#1a1a2e]">{khung.length === 1 ? khung[0].name : `${khung.length} khung`}</h3>
                <div className="mt-4 grid grid-cols-3 gap-1 rounded-2xl bg-gray-100 p-1">
                    {KIEU.map(([k, ten, Icon]) => (
                        <button
                            key={k}
                            type="button"
                            aria-pressed={kieu === k}
                            onClick={() => { setLoi(''); setKieu(k); }}
                            className={`flex items-center justify-center gap-1.5 whitespace-nowrap rounded-xl py-2.5 text-xs font-bold transition-all ${kieu === k ? 'bg-white text-[#e63946] shadow-sm' : 'text-gray-500 hover:text-gray-700'}`}
                        >
                            <Icon size={14} /> {ten}
                        </button>
                    ))}
                </div>
                {kieu === 'ngay' && (
                    <div className="mt-4 grid grid-cols-2 gap-3">
                        {oNgay('Từ ngày', tu, setTu)}
                        {oNgay('Đến hết ngày', den, setDen)}
                    </div>
                )}
                {(nguoc || hetKhung || loi) && (
                    <p className="mt-3 text-xs font-semibold text-red-600">
                        {loi || (nguoc ? 'Ngày kết thúc phải sau ngày bắt đầu.' : 'Bố cục này sẽ không còn khung nào cho khách.')}
                    </p>
                )}
                <div className="mt-5 flex gap-3">
                    <button type="button" onClick={dong} className="h-11 flex-1 rounded-xl border border-gray-200 text-sm font-semibold text-gray-600 transition-colors hover:bg-gray-50">Hủy</button>
                    <button
                        type="button"
                        onClick={bamLuu}
                        disabled={dangLuu || !duDuLieu}
                        className="flex h-11 flex-1 items-center justify-center gap-2 rounded-xl bg-[#e63946] text-sm font-bold text-white transition-all active:scale-95 disabled:opacity-40"
                    >
                        {dangLuu && <Loader2 size={16} className="animate-spin" />} Lưu
                    </button>
                </div>
            </div>
        </div>
    );
};

export default HienKhung;
