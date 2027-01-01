import { useEffect, useState } from 'react';
import axios from 'axios';
import { Bell, Loader2, Send, Users, X } from 'lucide-react';
import MenuChon from '../common/MenuChon';
import { authHeader } from '../../utils/auth';

// Báo sự cố booth về Telegram (tab Thiết bị): người nhận, giờ mở cửa, ngưỡng giấy, máy cần canh. Lưu ngay khi đổi.
const GIO = Array.from({ length: 48 }, (_, i) => {
    const g = `${String(Math.floor(i / 2)).padStart(2, '0')}:${i % 2 ? '30' : '00'}`;
    return { value: g, label: g };
});
const gioNgay = (ms) => new Date(ms).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' });
const gui = (than) => axios.post('/api/devices', { action: 'canh-bao', ...than }, { headers: authHeader() }).then((r) => r.data);
const chuLoi = (err) => err?.response?.data?.error || 'Không kết nối được, thử lại.';

const NUT = 'inline-flex h-10 items-center justify-center gap-1.5 rounded-xl px-4 text-sm font-bold transition-all active:scale-95 disabled:opacity-50';

const CanhBao = () => {
    const [d, setD] = useState(null);
    const [noi, setNoi] = useState(null); // { ma, bot, link }: đang chờ bấm Start trong Telegram
    const [ban, setBan] = useState('');
    const [tin, setTin] = useState(null); // { loi, chu }
    const [giay, setGiay] = useState('');

    useEffect(() => {
        let huy = false;
        axios.get('/api/devices', { params: { resource: 'canh-bao' }, headers: authHeader() })
            .then((r) => { if (!huy) { setD(r.data); setGiay(String(r.data.cai_dat.giay)); } })
            .catch((err) => { if (!huy) setTin({ loi: true, chu: chuLoi(err) }); });
        return () => { huy = true; };
    }, []);

    // Chờ người dùng bấm Start bên Telegram rồi tự nhận. Lỗi mạng thì hỏi tiếp; mã hết hạn (400) thì thôi.
    useEffect(() => {
        if (!noi) return undefined;
        let huy = false;
        let hen;
        const hoi = async () => {
            try {
                const kq = await gui({ viec: 'nhan' });
                if (huy) return;
                if (kq.chats) {
                    setD((cu) => ({ ...cu, chats: kq.chats }));
                    setNoi(null);
                    setTin({ chu: 'Đã nối Telegram.' });
                    return;
                }
            } catch (err) {
                if (huy) return;
                if (err?.response?.status === 400) { setNoi(null); setTin({ loi: true, chu: chuLoi(err) }); return; }
            }
            hen = setTimeout(hoi, 3000);
        };
        hen = setTimeout(hoi, 3000);
        return () => { huy = true; clearTimeout(hen); };
    }, [noi]);

    const lam = async (viec, ham) => {
        setBan(viec);
        setTin(null);
        try { await ham(); } catch (err) { setTin({ loi: true, chu: chuLoi(err) }); } finally { setBan(''); }
    };
    // Hiện ngay trên màn, máy chủ không nhận thì trả lại như cũ.
    const luu = (thay, xem) => lam('luu', async () => {
        const cu = d;
        setD(xem);
        try { await gui({ viec: 'luu', ...thay }); setTin({ chu: 'Đã lưu.' }); } catch (err) { setD(cu); setGiay(String(cu.cai_dat.giay)); throw err; }
    });
    const doiCaiDat = (k, v) => { if (d.cai_dat[k] !== v) luu({ [k]: v }, { ...d, cai_dat: { ...d.cai_dat, [k]: v } }); };
    const doiMay = (m) => luu({ theo_doi: { [m.id]: !m.theo_doi } }, { ...d, may: d.may.map((x) => (x.id === m.id ? { ...x, theo_doi: !x.theo_doi } : x)) });
    const luuGiay = () => {
        const n = parseInt(giay, 10);
        if (!(n >= 0 && n <= 1000)) return setGiay(String(d.cai_dat.giay));
        setGiay(String(n));
        return doiCaiDat('giay', n);
    };

    const nutNoi = (chu) => (
        <button type="button" disabled={!!ban} onClick={() => lam('noi', async () => setNoi(await gui({ viec: 'noi' })))} className={`${NUT} ${d.chats.length ? 'border border-gray-200 bg-white text-gray-600 hover:border-gray-300' : 'bg-[#229ed9] text-white'}`}>
            {ban === 'noi' ? <Loader2 size={16} className="animate-spin" /> : <Send size={16} />} {chu}
        </button>
    );

    return (
        <section className="rounded-2xl border border-gray-100 bg-white p-4 shadow-sm sm:p-6">
            <div className="mb-3 flex min-h-[32px] items-center justify-between gap-3">
                <h2 className="flex items-center gap-2 text-base font-bold text-[#1a1a2e]"><Bell size={18} className="text-[#e63946]" /> Báo sự cố về điện thoại</h2>
                {tin && <span role="status" className={`text-right text-xs font-semibold ${tin.loi ? 'text-red-600' : 'text-emerald-600'}`}>{tin.chu}</span>}
            </div>

            {!d ? (
                !tin && <Loader2 size={20} className="animate-spin text-gray-300" />
            ) : !d.co_bot ? (
                <p className="rounded-xl bg-gray-50 px-3 py-2.5 text-sm text-gray-500">Chưa có mã bot Telegram (TELEGRAM_BOT_TOKEN trên Vercel).</p>
            ) : (
                <div className="space-y-4">
                    {d.loi_gui && <p className="rounded-xl bg-red-50 px-3 py-2.5 text-xs font-semibold text-red-700">Tin gần nhất gửi chưa được. {d.loi_gui}</p>}

                    <div className="flex flex-wrap items-center gap-2">
                        {d.chats.map((c) => (
                            <span key={c.id} className="inline-flex h-10 items-center gap-1 rounded-xl bg-gray-100 pl-3 pr-1 text-sm font-semibold text-[#1a1a2e]">
                                <span className="max-w-[160px] truncate">{c.ten}</span>
                                <button
                                    type="button"
                                    aria-label={`Bỏ ${c.ten}`}
                                    disabled={!!ban}
                                    onClick={() => lam('bo', async () => { const kq = await gui({ viec: 'bo', id: c.id }); setD((cu) => ({ ...cu, chats: kq.chats })); })}
                                    className="grid h-8 w-8 place-items-center rounded-lg text-gray-500 hover:bg-gray-200"
                                >
                                    <X size={15} />
                                </button>
                            </span>
                        ))}
                        {!noi && nutNoi(d.chats.length ? 'Thêm người nhận' : 'Nối Telegram')}
                        {d.chats.length > 0 && !noi && (
                            <button type="button" disabled={!!ban} onClick={() => lam('thu', async () => { await gui({ viec: 'thu' }); setTin({ chu: 'Đã gửi tin thử.' }); })} className={`${NUT} border border-gray-200 bg-white text-gray-600 hover:border-gray-300`}>
                                {ban === 'thu' && <Loader2 size={16} className="animate-spin" />} Gửi thử
                            </button>
                        )}
                    </div>

                    {noi && (
                        <div className="rounded-xl border border-[#229ed9]/30 bg-[#229ed9]/5 p-3">
                            <div className="flex flex-wrap items-center gap-2">
                                <a href={noi.link} target="_blank" rel="noreferrer" className={`${NUT} bg-[#229ed9] text-white`}><Send size={16} /> Mở Telegram, bấm Start</a>
                                <a href={`https://t.me/${noi.bot}?startgroup=${noi.ma}`} target="_blank" rel="noreferrer" className={`${NUT} border border-gray-200 bg-white text-gray-600`}><Users size={16} /> Thêm vào nhóm</a>
                                <button type="button" onClick={() => setNoi(null)} className={`${NUT} text-gray-500`}>Hủy</button>
                            </div>
                            <p className="mt-2 flex items-center gap-1.5 text-xs font-semibold text-gray-500"><Loader2 size={14} className="animate-spin" /> Đang chờ tin từ Telegram</p>
                        </div>
                    )}

                    {d.chats.length > 0 && (
                        <>
                            <div className="grid grid-cols-2 gap-3 sm:max-w-md">
                                <div className="min-w-0">
                                    <span className="mb-1.5 block text-xs font-semibold text-gray-600">Giờ mở cửa</span>
                                    <div className="grid grid-cols-2 gap-1.5">
                                        {[['gio_mo', 'Mở cửa lúc'], ['gio_dong', 'Đóng cửa lúc']].map(([k, ten]) => (
                                            <MenuChon
                                                key={k}
                                                value={d.cai_dat[k]}
                                                options={GIO}
                                                onChange={(v) => doiCaiDat(k, v)}
                                                ariaLabel={ten}
                                                rongMenu={110}
                                                nutClassName="flex h-11 w-full items-center justify-center rounded-xl border border-gray-200 bg-gray-50 text-sm font-bold text-[#1a1a2e]"
                                            />
                                        ))}
                                    </div>
                                </div>
                                <label className="block min-w-0">
                                    <span className="mb-1.5 block text-xs font-semibold text-gray-600">Báo khi giấy còn</span>
                                    <span className="relative block">
                                        <input
                                            type="number"
                                            inputMode="numeric"
                                            min={0}
                                            max={1000}
                                            value={giay}
                                            onChange={(e) => setGiay(e.target.value)}
                                            onBlur={luuGiay}
                                            onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
                                            className="block h-11 w-full min-w-0 rounded-xl border border-gray-200 bg-gray-50 pl-3 pr-10 text-sm font-bold text-[#1a1a2e] focus:border-[#e63946] focus:bg-white focus:outline-none"
                                        />
                                        <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-xs font-semibold text-gray-400">tấm</span>
                                    </span>
                                </label>
                            </div>

                            {d.may.length > 0 && (
                                <div>
                                    <span className="mb-1.5 block text-xs font-semibold text-gray-600">Booth cần canh</span>
                                    <div className="flex flex-wrap gap-1.5">
                                        {d.may.map((m) => (
                                            <button
                                                key={m.id}
                                                type="button"
                                                aria-pressed={m.theo_doi}
                                                disabled={!!ban}
                                                onClick={() => doiMay(m)}
                                                className={`h-9 rounded-lg px-3 text-xs font-bold transition-all active:scale-95 ${m.theo_doi ? 'bg-[#e63946] text-white' : 'border border-gray-200 bg-white text-gray-500'}`}
                                            >
                                                {m.ten}
                                            </button>
                                        ))}
                                    </div>
                                </div>
                            )}

                            {d.gan_day.length > 0 && (
                                <div>
                                    <span className="mb-1.5 block text-xs font-semibold text-gray-600">Gần đây</span>
                                    <ul className="divide-y divide-gray-100 rounded-xl border border-gray-100">
                                        {d.gan_day.slice(0, 5).map((t, i) => (
                                            <li key={`${t.luc}-${i}`} className="flex items-baseline gap-3 px-3 py-2 text-xs">
                                                <span className="shrink-0 tabular-nums text-gray-400">{gioNgay(t.luc)}</span>
                                                <span className="min-w-0 font-semibold text-[#1a1a2e]">{t.chu}</span>
                                            </li>
                                        ))}
                                    </ul>
                                </div>
                            )}
                        </>
                    )}
                </div>
            )}
        </section>
    );
};

export default CanhBao;
