import { useMemo, useState } from 'react';
import { LAYOUTS } from '../../data/layouts';
import { iconBoCuc } from '../../utils/iconBoCuc';
import { gioDong, xepBoCuc } from '../../utils/kyDoanhThu';

// Phần chi tiết của trang Doanh thu: so với kỳ trước, giờ đông khách, bố cục khách chọn.

/** "▲ 12% so với tuần trước". pt null = không so được -> không hiện gì. toi: nằm trên thẻ nền tối. */
export const SoVoi = ({ pt, nhan, toi = false }) => {
    if (pt === null || pt === undefined) return null;
    const mau = pt > 0 ? (toi ? 'text-emerald-300' : 'text-emerald-700') : pt < 0 ? (toi ? 'text-rose-300' : 'text-red-600') : '';
    return (
        <span className={toi ? 'text-white/60' : 'text-gray-500'} title="Tính tới cùng thời điểm">
            <span className={`font-bold ${mau}`}>{pt > 0 ? '▲ ' : pt < 0 ? '▼ ' : ''}{Math.min(999, Math.abs(pt))}%</span> so với {nhan}
        </span>
    );
};

const KHUNG = 'rounded-2xl border border-gray-100 bg-white p-4 shadow-sm sm:p-5 md:rounded-3xl';
const TieuDe = ({ ten, phai }) => (
    <div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
        <h3 className="text-base font-black text-[#1a1a2e]">{ten}</h3>
        <span className="text-xs font-semibold text-gray-500">{phai}</span>
    </div>
);

// Cùng trục với bảng giá theo tuần ở Cài đặt (hàng = thứ, ngang = giờ) để đối chiếu giờ đông với khung giá.
const THU = [[1, 'T2'], [2, 'T3'], [3, 'T4'], [4, 'T5'], [5, 'T6'], [6, 'T7'], [0, 'CN']];
const THANG_MAU = ['#cce3fd', '#9dc8f7', '#519ced', '#2370cd', '#0f4a96']; // một màu, nhạt -> đậm
const O_TRONG = '#f1f2f4';
const mauO = (v, max) => (v > 0 ? THANG_MAU[Math.min(4, Math.ceil((v / max) * 5) - 1)] : O_TRONG);
const tenO = ({ thu, gio }) => `${THU.find(([n]) => n === thu)[1]}, ${gio}h đến ${gio + 1}h`;
const soLuot = (v) => `${v.toLocaleString('vi-VN', { maximumFractionDigits: 1 })} lượt`;

export const GioDongKhach = ({ ds, tu, den, chuKy }) => {
    const g = useMemo(() => gioDong(ds, { tu, den }), [ds, tu, den]);
    const [dangXem, setDangXem] = useState(null); // ô đang rê / chạm
    if (!g.tong) return null;
    const cot = Array.from({ length: g.gioCuoi - g.gioDau + 1 }, (_, i) => g.gioDau + i);
    const hang = THU.filter(([thu]) => g.soNgay[thu] > 0); // lọc vài ngày thì chỉ hiện đúng các thứ đó
    const dongNhat = THU.flatMap(([thu]) => cot.map((gio) => ({ thu, gio }))).find(({ thu, gio }) => g.o[thu][gio] === g.max);
    const buocNhan = cot.length > 12 ? 3 : cot.length > 6 ? 2 : 1;
    return (
        <div className={KHUNG}>
            <TieuDe ten="Giờ đông khách" phai={chuKy} />
            <p className="mb-2 text-xs font-semibold text-[#1a1a2e]">
                {dangXem ? `${tenO(dangXem)}: ${soLuot(g.o[dangXem.thu][dangXem.gio])}` : `Đông nhất ${tenO(dongNhat)}: ${soLuot(g.max)}`}
            </p>
            <div
                role="img"
                aria-label={`Lượt chụp trung bình theo thứ và giờ. Đông nhất ${tenO(dongNhat)}, ${soLuot(g.max)}.`}
                className="grid gap-[2px]"
                style={{ gridTemplateColumns: `24px repeat(${cot.length}, minmax(0, 1fr))` }}
                onPointerLeave={() => setDangXem(null)}
            >
                {hang.map(([thu, ten]) => [
                    <span key={ten} className="self-center text-[11px] font-bold text-gray-500">{ten}</span>,
                    ...cot.map((gio) => (
                        <div
                            key={`${thu}-${gio}`}
                            onPointerEnter={() => setDangXem({ thu, gio })}
                            onClick={() => setDangXem({ thu, gio })}
                            className={`h-6 rounded-[3px] sm:h-7 ${dangXem?.thu === thu && dangXem?.gio === gio ? 'ring-2 ring-[#1a1a2e]' : ''}`}
                            style={{ background: mauO(g.o[thu][gio], g.max) }}
                        />
                    )),
                ])}
                <span />
                {cot.map((gio, i) => (
                    <span key={gio} className="overflow-visible whitespace-nowrap text-[10px] font-semibold text-gray-500">{i % buocNhan === 0 ? `${gio}h` : ''}</span>
                ))}
            </div>
            <div className="mt-2 flex items-center justify-end gap-1 text-[10px] font-semibold text-gray-500">
                Vắng
                {[O_TRONG, ...THANG_MAU].map((m) => <i key={m} className="h-2.5 w-4 rounded-[2px]" style={{ background: m }} />)}
                Đông
            </div>
        </div>
    );
};

const BO_CUC = new Map(LAYOUTS.map((l) => [l.id, l]));
export const tenBoCuc = (id) => (BO_CUC.has(id) ? (BO_CUC.get(id).idPhoto ? 'Ảnh thẻ' : BO_CUC.get(id).name) : id);
const SO_DONG = 7;

export const BoCucKhachChon = ({ ds, chuKy }) => {
    const het = useMemo(() => xepBoCuc(ds), [ds]);
    if (!het.length) return null;
    const dau = het.length > SO_DONG ? het.slice(0, SO_DONG - 1) : het;
    const con = het.slice(dau.length);
    const dong = con.length ? [...dau, { id: '', luot: con.reduce((n, x) => n + x.luot, 0), tiLe: con.reduce((n, x) => n + x.tiLe, 0) }] : dau;
    const max = Math.max(...dong.map((x) => x.luot));
    return (
        <div className={KHUNG}>
            <TieuDe ten="Bố cục khách chọn" phai={chuKy} />
            <ul className="space-y-2">
                {dong.map(({ id, luot, tiLe }) => (
                    <li key={id || 'khac'} className="flex items-center gap-2.5">
                        <span className="grid h-8 w-8 shrink-0 place-items-center">
                            {iconBoCuc[BO_CUC.get(id)?.icon] && <img src={iconBoCuc[BO_CUC.get(id).icon]} alt="" className="max-h-8 max-w-8 object-contain" />}
                        </span>
                        <span className="w-[52px] shrink-0 truncate text-xs font-bold text-[#1a1a2e]">{id ? tenBoCuc(id) : `${con.length} khác`}</span>
                        <span className="min-w-0 flex-1"><i className="block h-3.5 bg-[#2370cd]" style={{ width: `${Math.max(1, (luot / max) * 100)}%` }} /></span>
                        <span className="w-[78px] shrink-0 whitespace-nowrap text-right text-xs font-bold tabular-nums text-[#1a1a2e]">{luot} <span className="font-semibold text-gray-500">{Math.round(tiLe * 100)}%</span></span>
                    </li>
                ))}
            </ul>
        </div>
    );
};
