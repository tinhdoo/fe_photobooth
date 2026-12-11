import { useMemo, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import MenuChon from '../common/MenuChon';
import { docLichGia, docPhut, doDaiKhung, khungTrung, ngayKhung, quetTuan } from '../../utils/pricing';

// Giá theo khung giờ (Cài đặt trên cloud): mỗi khung = các ngày trong tuần + từ giờ – đến giờ + giá, ngoài mọi
// khung là giá gốc. Thay "Hẹn giờ đổi giá" kiểu mốc kích hoạt (phải đặt cả mốc trả giá về). Mốc kiểu cũ vẫn
// hiện để xoá và booth vẫn tính cho tới khi xoá. Bảng tuần vẽ từ chính getCurrentPricing -> khớp booth.

const THU = [[1, 'T2'], [2, 'T3'], [3, 'T4'], [4, 'T5'], [5, 'T6'], [6, 'T7'], [0, 'CN']];
const TEN_THU = Object.fromEntries(THU);
const NHANH = [['T2–T6', [1, 2, 3, 4, 5]], ['T7, CN', [6, 0]], ['Cả tuần', [1, 2, 3, 4, 5, 6, 0]]];
const gio = (p) => `${String(Math.floor(p / 60)).padStart(2, '0')}:${String(p % 60).padStart(2, '0')}`;
const GIO_TU = Array.from({ length: 48 }, (_, i) => ({ value: gio(i * 30), label: gio(i * 30) }));
const GIO_DEN = Array.from({ length: 48 }, (_, i) => ({ value: gio((i + 1) * 30), label: gio((i + 1) * 30) }));
// id = lúc thêm (ms), như mốc kiểu cũ; khung trùng nhau (không nên có) thì khung thêm sau thắng.
const idMoi = () => String(Date.now());
const tien = (v) => `${Number(v || 0).toLocaleString('vi-VN')}đ`;
const gon = (v) => (v % 1000 === 0 ? `${v / 1000}K` : tien(v));

// Một hue xanh, nhạt -> đậm theo giá (đã chạy validate_palette --ordinal). Giá gốc để xám.
const RAMP = { 1: ['#2370cd'], 2: ['#84b9f3', '#1b64be'], 3: ['#84b9f3', '#338ced', '#1757ac'], 4: ['#84b9f3', '#519ced', '#2370cd', '#0f4a96'] };
const NEN_NHAT = new Set(['#84b9f3', '#519ced', '#338ced']); // chữ tối trên nền nhạt, chữ trắng trên nền đậm

// [1,2,3,4,5] -> "T2–T6", [6,0] -> "T7, CN", đủ 7 -> "Hằng ngày".
export const tenNgay = (days) => {
    const co = new Set(days);
    if (co.size === 7) return 'Hằng ngày';
    const doan = [];
    THU.forEach(([n], i) => {
        if (!co.has(n)) return;
        const cuoi = doan[doan.length - 1];
        if (cuoi && cuoi[1] === i - 1) cuoi[1] = i;
        else doan.push([i, i]);
    });
    return doan.map(([a, b]) => (b - a >= 2
        ? `${THU[a][1]}–${THU[b][1]}`
        : THU.slice(a, b + 1).map(([, t]) => t).join(', '))).join(', ');
};
const tenGio = (k) => (k.tu === '00:00' && k.den === '24:00'
    ? 'Cả ngày'
    : `${k.tu}–${k.den}${docPhut(k.den) <= docPhut(k.tu) ? ' hôm sau' : ''}`);
const gioMocCu = (it) => {
    const d = new Date(it.run_at);
    if (isNaN(d)) return it.run_at || '--';
    const h = (n) => String(n).padStart(2, '0');
    return it.repeat === 'daily'
        ? `Hằng ngày ${h(d.getHours())}:${h(d.getMinutes())}`
        : `${h(d.getHours())}:${h(d.getMinutes())} · ${h(d.getDate())}/${h(d.getMonth() + 1)}`;
};

const XemTuan = ({ configs }) => {
    const tuan = useMemo(() => quetTuan(configs), [configs]);
    const goc = { price: parseInt(configs.price) || 60000, print_price: parseInt(configs.print_price) || 20000 };
    const khoa = (d) => `${d.price}|${d.print_price}`;
    const laGoc = (d) => d.price === goc.price && d.print_price === goc.print_price;
    const muc = [...new Map(tuan.flatMap((n) => n.doan).filter((d) => !laGoc(d)).map((d) => [khoa(d), d])).values()]
        .sort((a, b) => a.price - b.price || a.print_price - b.print_price);
    const ramp = RAMP[Math.min(muc.length, 4)] || [];
    const mau = new Map(muc.map((d, i) => [khoa(d), ramp[muc.length > 4 ? Math.round((i * 3) / (muc.length - 1)) : i]]));
    const nhan = (d) => (d.price === goc.price && d.print_price !== goc.print_price ? `In ${gon(d.print_price)}` : gon(d.price));
    const bayGio = new Date();
    const phutNay = bayGio.getHours() * 60 + bayGio.getMinutes();

    return (
        <div>
            <div className="space-y-1">
                {tuan.map(({ thu, doan }) => (
                    <div key={thu} className="flex items-center gap-2">
                        <span className={`w-6 shrink-0 text-[11px] font-bold ${thu === bayGio.getDay() ? 'text-[#e63946]' : 'text-gray-400'}`}>{TEN_THU[thu]}</span>
                        <div className="relative h-7 min-w-0 flex-1 overflow-hidden rounded-md">
                            {doan.map((d) => {
                                const nen = laGoc(d) ? null : mau.get(khoa(d));
                                return (
                                    <div
                                        key={d.tu}
                                        title={`${TEN_THU[thu]} ${gio(d.tu)}–${gio(d.den)} · Chụp ${tien(d.price)} · In ${tien(d.print_price)}`}
                                        className={`absolute inset-y-0 flex items-center justify-center overflow-hidden whitespace-nowrap text-[10px] font-bold ${d.tu > 0 ? 'border-l-2 border-white' : ''} ${nen ? (NEN_NHAT.has(nen) ? 'text-[#1a1a2e]' : 'text-white') : 'bg-gray-100 text-gray-400'}`}
                                        style={{ left: `${(d.tu / 1440) * 100}%`, width: `${((d.den - d.tu) / 1440) * 100}%`, background: nen || undefined }}
                                    >
                                        {d.den - d.tu >= 150 && nhan(d)}
                                    </div>
                                );
                            })}
                            {thu === bayGio.getDay() && (
                                <div className="pointer-events-none absolute inset-y-0 w-0.5 bg-[#e63946]" style={{ left: `${(phutNay / 1440) * 100}%` }} />
                            )}
                        </div>
                    </div>
                ))}
            </div>
            <div className="relative ml-8 mt-1 h-3 text-[10px] font-semibold text-gray-400">
                {[0, 6, 12, 18, 24].map((h) => (
                    <span key={h} className="absolute" style={{ left: `${(h / 24) * 100}%`, transform: `translateX(${h === 0 ? 0 : h === 24 ? -100 : -50}%)` }}>{h}h</span>
                ))}
            </div>
            <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[11px] font-semibold text-gray-500">
                <span className="flex items-center gap-1.5"><i className="h-2.5 w-2.5 rounded-sm bg-gray-200" />Giá gốc {gon(goc.price)} · in {gon(goc.print_price)}</span>
                {muc.map((d) => (
                    <span key={khoa(d)} className="flex items-center gap-1.5">
                        <i className="h-2.5 w-2.5 rounded-sm" style={{ background: mau.get(khoa(d)) }} />
                        {gon(d.price)} · in {gon(d.print_price)}
                    </span>
                ))}
            </div>
        </div>
    );
};

const O_NHAP = 'block w-full min-w-0 rounded-xl border border-gray-200 bg-white px-3 py-2.5 pr-7 text-sm font-bold text-[#1a1a2e] transition-all focus:border-[#e63946] focus:outline-none focus:ring-2 focus:ring-[#e63946]/20';

const GiaKhungGio = ({ configs, luu, bao }) => {
    const lich = docLichGia(configs.price_schedule);
    const khung = lich
        .map((it, viTri) => ({ it, viTri }))
        .filter(({ it }) => it.kieu === 'khung')
        .sort((a, b) => {
            const thuDau = (k) => Math.min(...ngayKhung(k).map((d) => (d + 6) % 7));
            return thuDau(a.it) - thuDau(b.it) || (docPhut(a.it.tu) ?? 0) - (docPhut(b.it.tu) ?? 0);
        });
    const mocCu = lich.map((it, viTri) => ({ it, viTri })).filter(({ it }) => it.kieu !== 'khung');
    const [form, setForm] = useState(null); // { id?, days, tu, den, price, print_price }
    const [loi, setLoi] = useState('');

    const moForm = (k) => {
        setLoi('');
        setForm(k
            ? { id: k.id, days: ngayKhung(k), tu: k.tu, den: k.den, price: k.price || '', print_price: k.print_price || '', enabled: k.enabled }
            : { days: [1, 2, 3, 4, 5], tu: '14:00', den: '17:00', price: '', print_price: '' });
    };
    const doiForm = (thay) => { setLoi(''); setForm((f) => ({ ...f, ...thay })); };

    const luuForm = () => {
        const so = (v) => (parseInt(v) > 0 ? String(parseInt(v)) : '');
        const item = {
            id: form.id || idMoi(),
            kieu: 'khung',
            days: THU.map(([n]) => n).filter((n) => form.days.includes(n)),
            tu: form.tu,
            den: form.den,
            price: so(form.price),
            print_price: so(form.print_price),
            ...(form.enabled === false ? { enabled: false } : {}),
        };
        if (!item.days.length) return setLoi('Chọn ít nhất một ngày.');
        if (item.tu === item.den || !doDaiKhung(item)) return setLoi('Giờ bắt đầu và kết thúc trùng nhau.');
        if (!item.price && !item.print_price) return setLoi('Nhập giá cho khung giờ.');
        const trung = khung.find(({ it }) => it.id !== item.id && khungTrung(it, item));
        if (trung) return setLoi(`Trùng giờ với khung ${tenNgay(ngayKhung(trung.it))} · ${tenGio(trung.it)}.`);
        luu(form.id ? lich.map((it) => (it.kieu === 'khung' && it.id === form.id ? item : it)) : [...lich, item]);
        bao?.(form.id ? 'Đã lưu khung giờ.' : 'Đã thêm khung giờ.');
        setForm(null);
        return undefined;
    };
    const xoa = (viTri) => {
        luu(lich.filter((_, i) => i !== viTri));
        if (form?.id && lich[viTri]?.id === form.id) setForm(null);
        bao?.('Đã xoá.');
    };
    const batTat = (viTri) => luu(lich.map((it, i) => {
        if (i !== viTri) return it;
        const { enabled, ...con } = it;
        return enabled === false ? con : { ...con, enabled: false };
    }));

    const oGia = (key, nhan, goiY) => (
        <label className="block min-w-0">
            <span className="mb-1 block text-[11px] font-semibold text-gray-400">{nhan}</span>
            <span className="relative block">
                <input
                    type="number"
                    inputMode="numeric"
                    placeholder={goiY}
                    value={form[key]}
                    onChange={(e) => doiForm({ [key]: e.target.value })}
                    className={O_NHAP}
                />
                <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-xs font-semibold text-gray-400">đ</span>
            </span>
        </label>
    );

    return (
        <section className="rounded-2xl border border-gray-100 bg-white p-4 shadow-sm sm:p-6">
            <div className="mb-3 flex min-h-[32px] items-center justify-between gap-3">
                <h2 className="text-base font-bold text-[#1a1a2e]">Giá theo khung giờ</h2>
                {!form && (
                    <button
                        type="button"
                        onClick={() => moForm(null)}
                        className="flex shrink-0 items-center gap-1 rounded-xl border border-gray-200 px-3 py-1.5 text-xs font-bold text-[#e63946] transition-all hover:border-[#e63946]/40 active:scale-95"
                    >
                        <Plus size={14} /> Thêm khung giờ
                    </button>
                )}
            </div>

            <div className="space-y-3">
                {form && (
                    <div className="space-y-3 rounded-xl border border-[#e63946]/20 bg-[#e63946]/[0.03] p-3">
                        <div className="flex flex-wrap items-center gap-1">
                            {THU.map(([n, t]) => {
                                const on = form.days.includes(n);
                                return (
                                    <button
                                        key={n}
                                        type="button"
                                        aria-pressed={on}
                                        onClick={() => doiForm({ days: on ? form.days.filter((x) => x !== n) : [...form.days, n] })}
                                        className={`h-9 w-10 rounded-lg text-xs font-bold transition-all active:scale-95 ${on ? 'bg-[#e63946] text-white' : 'border border-gray-200 bg-white text-gray-400'}`}
                                    >
                                        {t}
                                    </button>
                                );
                            })}
                        </div>
                        <div className="flex flex-wrap gap-1">
                            {NHANH.map(([ten, days]) => (
                                <button
                                    key={ten}
                                    type="button"
                                    onClick={() => doiForm({ days })}
                                    className="rounded-lg px-2 py-1 text-xs font-bold text-[#e63946] hover:bg-[#e63946]/10"
                                >
                                    {ten}
                                </button>
                            ))}
                        </div>
                        <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2">
                            <MenuChon value={form.tu} options={GIO_TU} onChange={(v) => doiForm({ tu: v })} ariaLabel="Từ giờ" />
                            <span className="text-xs font-semibold text-gray-400">đến</span>
                            <MenuChon value={form.den} options={GIO_DEN} onChange={(v) => doiForm({ den: v })} ariaLabel="Đến giờ" />
                        </div>
                        <div className="grid grid-cols-2 gap-2">
                            {oGia('price', 'Giá chụp', configs.price)}
                            {oGia('print_price', 'In thêm 1 tờ', configs.print_price)}
                        </div>
                        {loi && <p className="text-xs font-semibold text-red-600">{loi}</p>}
                        <div className="flex justify-end gap-2">
                            <button type="button" onClick={() => setForm(null)} className="rounded-lg px-3 py-1.5 text-xs font-bold text-gray-500 hover:bg-gray-100">Huỷ</button>
                            <button type="button" onClick={luuForm} className="rounded-lg bg-[#e63946] px-4 py-1.5 text-xs font-bold text-white active:scale-95">
                                {form.id ? 'Lưu' : 'Thêm'}
                            </button>
                        </div>
                    </div>
                )}

                {khung.length === 0 && mocCu.length === 0 ? (
                    !form && <p className="rounded-xl bg-gray-50 px-3 py-2.5 text-sm text-gray-400">Chưa có khung giờ.</p>
                ) : (
                    <>
                        <XemTuan configs={configs} />
                        {khung.length > 0 && (
                            <div className="divide-y divide-gray-100 overflow-hidden rounded-xl border border-gray-100">
                                {khung.map(({ it, viTri }) => {
                                    const bat = it.enabled !== false;
                                    return (
                                        <div key={it.id || viTri} className={`flex items-center gap-3 px-3 py-2.5 ${form?.id === it.id ? 'bg-[#e63946]/[0.04]' : ''}`}>
                                            <button type="button" onClick={() => moForm(it)} className={`min-w-0 flex-1 text-left ${bat ? '' : 'opacity-45'}`}>
                                                <div className="text-sm font-bold text-[#1a1a2e]">{tenNgay(ngayKhung(it))} · {tenGio(it)}</div>
                                                <div className="mt-0.5 text-xs text-gray-500">
                                                    Chụp {it.price ? tien(it.price) : 'giá gốc'} · In {it.print_price ? tien(it.print_price) : 'giá gốc'}
                                                </div>
                                            </button>
                                            <button
                                                type="button"
                                                role="switch"
                                                aria-checked={bat}
                                                aria-label={bat ? 'Tắt khung giờ' : 'Bật khung giờ'}
                                                onClick={() => batTat(viTri)}
                                                className={`relative h-6 w-11 shrink-0 rounded-full transition-colors ${bat ? 'bg-[#e63946]' : 'bg-gray-300'}`}
                                            >
                                                <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all ${bat ? 'left-[22px]' : 'left-0.5'}`} />
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => xoa(viTri)}
                                                aria-label="Xoá khung giờ"
                                                className="grid h-9 w-9 shrink-0 place-items-center rounded-lg text-gray-400 transition-all hover:bg-red-50 hover:text-red-600 active:scale-95"
                                            >
                                                <Trash2 size={16} />
                                            </button>
                                        </div>
                                    );
                                })}
                            </div>
                        )}
                        {mocCu.length > 0 && (
                            <div>
                                <p className="mb-1.5 text-[11px] font-semibold text-gray-400">Mốc kiểu cũ (vẫn đang chạy)</p>
                                <div className="divide-y divide-gray-100 overflow-hidden rounded-xl border border-dashed border-gray-200">
                                    {mocCu.map(({ it, viTri }) => (
                                        <div key={it.id || viTri} className="flex items-center gap-3 px-3 py-2">
                                            <div className="min-w-0 flex-1">
                                                <div className="text-sm font-bold text-gray-500">{gioMocCu(it)}</div>
                                                <div className="text-xs text-gray-400">Chụp {tien(it.price)} · In {tien(it.print_price)}</div>
                                            </div>
                                            <button
                                                type="button"
                                                onClick={() => xoa(viTri)}
                                                aria-label="Xoá mốc"
                                                className="grid h-9 w-9 shrink-0 place-items-center rounded-lg text-gray-400 transition-all hover:bg-red-50 hover:text-red-600 active:scale-95"
                                            >
                                                <Trash2 size={16} />
                                            </button>
                                        </div>
                                    ))}
                                </div>
                            </div>
                        )}
                    </>
                )}
            </div>
        </section>
    );
};

export default GiaKhungGio;
