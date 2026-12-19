import { giuManInThem, luuInThem, xoaLuotDangDo } from '../../utils/luotDangDo';
import { useEffect, useRef, useState } from 'react';
import QRCodeStyling from 'qr-code-styling';
import axios from 'axios';
import { QrCode, Printer, Loader2, CheckCircle2, AlertTriangle, ArrowLeft } from 'lucide-react';
import { useWorkflow, themViecNen } from '../../context/WorkflowContext';
import Payment from './Payment';
import { luaChonInThem, guiLenhInThem, ghiLuotInThem, hoiLenhIn, lyDoCho } from '../../utils/inThem';

import { API_URL, CLOUD_API_URL } from '../../config/api';
import { guiRemote } from '../../remote/remoteBooth';
import TichDiemKetQua from '../tichDiem/TichDiemKetQua';

const AUTO_HOME_MS = 5 * 60 * 1000; // 5 phút không ai chạm
const TRAN_MS = 15 * 60 * 1000; // trần ở màn QR (màn cảm ứng chạm ma vẫn về trang chủ)
const formatVnd = (n) => `${Number(n || 0).toLocaleString('vi-VN')} VNĐ`;
const taoMa = () => (window.crypto?.randomUUID
    ? window.crypto.randomUUID()
    : `${Date.now().toString(16)}-${Math.random().toString(16).slice(2)}`);

const Result = () => {
    const { resetSession, sessionData, configs, isEventMode, isIdleHeld } = useWorkflow();
    const finalImage = sessionData.finalImage;
    const sessionId = sessionData.sessionId;
    const logoUrl = configs?.logo_main || '/logo_tomato.png';
    const primaryTextColor = configs?.brand_text_primary || '#7B5E43';
    const secondaryTextColor = configs?.brand_text_secondary || '#5E6B78';
    const [viewUrl, setViewUrl] = useState('');
    const qrRef = useRef(null);

    // IN THÊM: null (màn QR) | {buoc:'chon'} | {buoc:'tra', lua, maLan} | {buoc:'in', lua, thanhToan, maLan, loi?}.
    // maLan sinh lúc VÀO màn trả tiền: đơn chuyển khoản mang mã này (không mang mã album gốc), nên Doanh thu ghép đơn
    // vào đúng lần in thêm, hoặc hiện thành dòng QR riêng nếu bản ghi in thêm chưa lên — không lẫn vào lượt gốc.
    // Chỉ khi lượt này đã trả tiền và đã in (chế độ Sự kiện không thu tiền -> ẩn, nhân viên in thêm ở bảng nhân viên).
    const [inThem, setInThem] = useState(() => {
        const saved = sessionData.inThemKhoiPhuc;
        if (saved?.buoc !== 'in') return saved || null;
        if (saved.pending) return null; // lệnh đã nằm trong hàng đợi: theo dõi tiếp ở màn QR (dangInThem)
        return { ...saved, loi: saved.loi || 'Đã phục hồi lượt in thêm. Vui lòng kiểm tra lệnh cũ.' };
    });
    const [daInThem, setDaInThem] = useState(null); // số bản vừa in thêm xong -> báo trên màn QR
    // Các lệnh in thêm backend đã NHẬN, đang in: {jobId, trang, lyDo}. Khách không phải đứng chờ: về màn QR ngay như lượt gốc.
    const [dangInThem, setDangInThem] = useState(() => {
        const saved = sessionData.inThemKhoiPhuc;
        return saved?.buoc === 'in' && saved.pending ? [{ jobId: saved.pending, trang: saved, lyDo: '' }] : [];
    });
    const coInThem = !isEventMode && sessionData.paymentStatus === 'completed' && !!sessionData.printedSessionId;
    const luaChon = luaChonInThem(configs, sessionData.layout, sessionData.source === 'upload', sessionData.giaLuot);
    const [chon, setChon] = useState(0);
    // Tích điểm thẻ mèo: lượt đã trả tiền (không phải Sự kiện), đã lưu cloud, không trả bằng voucher tích điểm.
    const coTichDiem = String(configs?.tich_diem_bat) === 'true' && !isEventMode
        && sessionData.paymentStatus === 'completed' && !!sessionId && !sessionData.paymentCodeLoyalty;
    const [moTichDiem, setMoTichDiem] = useState(false);
    const [daTichDiem, setDaTichDiem] = useState(false);
    // Lệnh in của LƯỢT GỐC: backend xếp hàng rồi in sau, nên tới màn này máy in mới hết giấy / đang mở nắp / lỗi thì khách chỉ
    // thấy "Ảnh đã sẵn sàng" mà không có ảnh. null = đang in / đã in xong | {loi:false, lyDo} đang chờ máy in | {loi:true, lyDo}.
    const [tinhTrangIn, setTinhTrangIn] = useState(null);
    const maIn = sessionData.printedSessionId;
    useEffect(() => {
        if (!maIn) return undefined;
        let huy = false;
        let t = null;
        const hoi = async () => {
            let xong = false;
            try {
                const r = await axios.get(`${API_URL}/api/print/jobs`, { params: { session_id: maIn, limit: 10 }, timeout: 8000 });
                // Lệnh in thêm (uuid 'it-...') cùng mã lượt: bỏ qua, kẻo in thêm xong là che mất việc ảnh gốc chưa in được.
                const job = (Array.isArray(r.data) ? r.data : []).find((j) => !String(j?.uuid || '').startsWith('it-'));
                if (huy || !job) return;
                if (job.status === 'sent') { xong = true; setTinhTrangIn(null); }
                else if (job.status === 'failed') setTinhTrangIn({ loi: true, lyDo: job.error_message || 'Máy in báo lỗi' });
                else if (job.status === 'pending' || job.status === 'waiting') {
                    const lyDo = lyDoCho(job);
                    setTinhTrangIn(lyDo ? { loi: false, lyDo } : null);
                } else setTinhTrangIn(null); // 'review': nhân viên đối soát, không báo khách
            } catch {
                // backend bận -> hỏi lại lần sau
            } finally {
                if (!huy && !xong) t = setTimeout(hoi, 5000);
            }
        };
        hoi();
        return () => { huy = true; clearTimeout(t); };
    }, [maIn]);

    const inThemRef = useRef(inThem);
    inThemRef.current = inThem;

    useEffect(() => {
        if (viewUrl && qrRef.current) {
            qrRef.current.innerHTML = '';
            const qrCode = new QRCodeStyling({
                width: 264,
                height: 264,
                data: viewUrl,
                margin: 8, // chừa lề trắng cho điện thoại quét dễ (cùng p-3 của khung)
                qrOptions: { errorCorrectionLevel: 'L' },
                dotsOptions: { color: secondaryTextColor, type: 'square' },
                cornersSquareOptions: { type: 'extra-rounded', color: primaryTextColor },
                cornersDotOptions: { type: 'dot', color: '#C8A47A' }
            });
            qrCode.append(qrRef.current);
        }
        // inThem: quay lại màn QR thì khung QR được dựng lại -> vẽ lại mã.
    }, [viewUrl, primaryTextColor, secondaryTextColor, inThem]);

    useEffect(() => {
        const fetchViewUrl = async () => {
            if (!sessionId) {
                setViewUrl(finalImage);
                return;
            }
            const albumBaseUrl = CLOUD_API_URL || window.location.origin;
            setViewUrl(`${albumBaseUrl}/album/${sessionId}`);
        };
        // Điện thoại đang điều khiển (nếu có): báo xong lượt + MÃ album (đã lưu cloud xong mới có sessionId) -> điện
        // thoại tự chuyển sang album. Không có mã (lưu lỗi) thì điện thoại nhắc quét QR trên màn booth.
        guiRemote({ buoc: 'het_luot', tuChupSau: null, albumId: sessionId || null });
        fetchViewUrl();
    }, [sessionId, finalImage]);

    // Tự VỀ TRANG CHỦ khi 5 phút không ai chạm (khách quét xong bỏ đi mà KHÔNG bấm nút) -> giải phóng booth cho khách
    // sau + để máy ảnh về nghỉ. KHÔNG về khi đang gửi lệnh in thêm, hoặc khách đang trả tiền in thêm dở (đã nhét tiền,
    // đơn chuyển khoản còn hạn). Lệnh in thêm đã trả tiền cần giữ màn hình đến khi xử lý xong.
    // Deps [] (mount 1 lần): resetSession đổi tham chiếu mỗi giây (đồng hồ phiên); closure cũ vẫn đúng vì nó đọc
    // pendingMediaUpload ở cấp module.
    useEffect(() => {
        let lanCuoi = Date.now();
        let tuLuc = Date.now();
        const cham = () => { lanCuoi = Date.now(); };
        const SU_KIEN = ['pointerdown', 'touchstart', 'keydown'];
        SU_KIEN.forEach((e) => window.addEventListener(e, cham, { capture: true, passive: true }));
        let daVe = false;
        const t = setInterval(() => {
            const dang = inThemRef.current;
            const giu = giuManInThem(dang, isIdleHeld);
            if (giu) lanCuoi = Date.now();
            // Trần chỉ tính khi khách không ở giữa luồng in thêm (chọn / trả tiền / đang in).
            if (giu || (dang && !dang.loi)) tuLuc = Date.now();
            if (!daVe && (Date.now() - lanCuoi > AUTO_HOME_MS || Date.now() - tuLuc > TRAN_MS)) {
                daVe = true;
                resetSession();
            }
        }, 1000);
        return () => {
            clearInterval(t);
            SU_KIEN.forEach((e) => window.removeEventListener(e, cham, { capture: true }));
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // Trả tiền xong -> in ngay; ghi doanh thu chạy nền (thử lại vài lần, Về trang chủ chờ nó xong).
    const dangInRef = useRef(false); // chặn bấm Thử lại hai lần liền
    const batDauIn = async (trang) => {
        if (dangInRef.current) return;
        dangInRef.current = true;
        const current = { ...trang, buoc: 'in', loi: null, cho: '' };
        luuInThem(sessionData, current);
        setInThem(current);
        let jobId;
        try {
            const kq = await guiLenhInThem({ maInGoc: sessionData.printedSessionId, soTo: trang.lua.soTo, maLan: trang.maLan, jobIdCu: trang.pending, chiGui: true });
            jobId = kq.job?.id;
        } catch (e) {
            const msg = e.response?.data?.error || e.message || 'không rõ';
            const failed = { ...current, loi: msg, pending: e.pending || null };
            luuInThem(sessionData, failed);
            setInThem(failed);
            return;
        } finally {
            dangInRef.current = false;
        }
        luuInThem(sessionData, { ...current, pending: jobId }); // trang tải lại giữa chừng: theo dõi tiếp đúng lệnh này
        setDaInThem(null);
        setDangInThem((ds) => [...ds.filter((l) => l.jobId !== jobId), { jobId, trang: current, lyDo: '' }]);
        setInThem(null);
    };

    // Theo dõi các lệnh in thêm: in xong thì báo, máy in vướng thì hiện lý do, lệnh hỏng thì mở màn Thử lại (cùng mã nên không in
    // trùng, không trả tiền lại). Khách về trang chủ lúc nào cũng được, lệnh nằm trong hàng đợi của backend.
    const dangInThemRef = useRef(dangInThem);
    dangInThemRef.current = dangInThem;
    const coLenhThem = dangInThem.length > 0;
    useEffect(() => {
        if (!coLenhThem) return undefined;
        let huy = false;
        let t = null;
        const hoi = async () => {
            for (const l of dangInThemRef.current) {
                const job = await hoiLenhIn(l.jobId);
                if (huy) return;
                if (!job) continue;
                const bo = () => setDangInThem((ds) => ds.filter((x) => x.jobId !== l.jobId));
                if (job.status === 'sent') {
                    bo();
                    setDaInThem((n) => (n || 0) + l.trang.lua.soLuong);
                    if (dangInThemRef.current.length <= 1 && !inThemRef.current) xoaLuotDangDo();
                } else if (job.status === 'failed') {
                    if (inThemRef.current) continue; // khách đang trả tiền lần khác: để lần hỏi sau
                    bo();
                    const hong = { ...l.trang, loi: job.error_message || 'Máy in báo lỗi', pending: null };
                    luuInThem(sessionData, hong);
                    setInThem(hong);
                    break; // màn lỗi đã mở: các lệnh còn lại hỏi tiếp ở lượt sau
                } else {
                    const lyDo = job.status === 'review' ? 'Cần kiểm tra số tờ đã ra' : lyDoCho(job);
                    if (lyDo !== l.lyDo) setDangInThem((ds) => ds.map((x) => (x.jobId === l.jobId ? { ...x, lyDo } : x)));
                }
            }
            if (!huy) t = setTimeout(hoi, 4000);
        };
        hoi();
        return () => { huy = true; clearTimeout(t); };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [coLenhThem]);

    // Lệnh in thêm hỏng khi khách đã rời máy: cứ 45 giây không ai chạm thì tự thử lại (cùng mã, backend chỉ in phần thiếu, không in
    // trùng). Quá 15 phút thì về trang chủ cho khách sau: lệnh hỏng nằm đầu bảng nhân viên.
    const dangLoiThem = inThem?.buoc === 'in' && !!inThem.loi;
    const loiThemTuRef = useRef(0);
    useEffect(() => {
        if (!dangLoiThem) return undefined;
        loiThemTuRef.current ||= Date.now();
        let moc = Date.now();
        const cham = () => { moc = Date.now(); loiThemTuRef.current = Date.now(); };
        window.addEventListener('pointerdown', cham, { capture: true, passive: true });
        const t = setInterval(() => {
            if (Date.now() - moc < 45 * 1000) return;
            moc = Date.now();
            if (Date.now() - loiThemTuRef.current > 15 * 60 * 1000) resetSession();
            else if (inThemRef.current?.buoc === 'in') batDauIn(inThemRef.current);
        }, 1000);
        return () => { clearInterval(t); window.removeEventListener('pointerdown', cham, { capture: true }); };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [dangLoiThem]);

    const traXong = (thanhToan) => {
        const dang = inThemRef.current;
        if (!dang?.lua || !dang.maLan) return;
        const trang = { lua: dang.lua, thanhToan, maLan: dang.maLan };
        luuInThem(sessionData, { ...trang, buoc: 'in' });
        // Ghi doanh thu NGAY khi đã nhận tiền (kể cả nếu máy in lỗi): tiền khách trả phải có trên trang Doanh thu.
        themViecNen(ghiLuotInThem({
            maLan: trang.maLan,
            maAlbum: sessionId,
            sessionData,
            thanhToan,
            lua: trang.lua,
        }).catch((e) => console.error('[Result] ghi doanh thu in thêm lỗi (còn trong kho chờ, gửi bù lần sau):', e)));
        batDauIn(trang);
    };

    const nen = { backgroundImage: configs?.['bg_qr-photo'] ? `url('${configs['bg_qr-photo']}')` : 'none' };

    if (inThem?.buoc === 'tra') {
        return (
            <Payment
                inThem={{
                    soTien: inThem.lua.soTien,
                    soLuong: inThem.lua.soLuong,
                    maLan: inThem.maLan,
                    trang: inThem,
                    onXong: traXong,
                    onQuayLai: () => { xoaLuotDangDo(); setInThem({ buoc: 'chon' }); },
                }}
            />
        );
    }

    if (inThem?.buoc === 'chon') {
        const lua = luaChon[chon] || luaChon[0];
        return (
            <div className="relative flex h-full w-full flex-col items-center justify-center bg-[#FFF8E7] bg-cover bg-center p-8 font-serif" style={nen}>
                <button
                    type="button"
                    onClick={() => setInThem(null)}
                    className="absolute left-6 top-6 z-10 flex items-center gap-2 rounded-full bg-white/80 px-6 py-3 font-bold shadow-sm backdrop-blur active:scale-95"
                    style={{ color: primaryTextColor }}
                >
                    <ArrowLeft size={24} />
                    <span>Quay lại</span>
                </button>
                <h2 className="mb-12 text-center text-5xl font-bold uppercase tracking-wide" style={{ color: primaryTextColor }}>
                    In thêm ảnh
                </h2>
                <div className="mb-12 flex gap-6">
                    {luaChon.map((o, i) => (
                        <button
                            type="button"
                            key={o.soTo}
                            onClick={() => setChon(i)}
                            className={`flex h-32 w-32 items-center justify-center rounded-3xl text-5xl font-bold shadow-lg transition-all ${chon === i ? 'scale-110 bg-[#D5B895] text-white' : 'bg-[#F6E6C9]'}`}
                            style={chon === i ? undefined : { color: primaryTextColor }}
                        >
                            {o.soLuong}
                        </button>
                    ))}
                </div>
                <div className="mb-8 rounded-3xl bg-white/90 px-10 py-6 text-center shadow-md">
                    <p className="text-2xl font-bold" style={{ color: primaryTextColor }}>In thêm {lua.soLuong} bản</p>
                    <p className="mt-2 text-3xl font-bold" style={{ color: secondaryTextColor }}>{formatVnd(lua.soTien)}</p>
                </div>
                <button
                    type="button"
                    onClick={() => {
                        const trang = { buoc: 'tra', lua, maLan: taoMa() };
                        luuInThem(sessionData, trang);
                        setInThem(trang);
                    }}
                    className="rounded-full bg-[#D5B895] px-12 py-4 text-xl font-bold text-white shadow-lg active:scale-95"
                >
                    Thanh toán
                </button>
            </div>
        );
    }

    if (inThem?.buoc === 'in') {
        return (
            <div className="flex h-full w-full flex-col items-center justify-center bg-[#FFF8E7] bg-cover bg-center p-8 font-serif" style={nen}>
                <div className="flex w-full max-w-xl flex-col items-center gap-5 rounded-3xl bg-white/90 p-12 text-center shadow-md">
                    {inThem.loi ? (
                        <>
                            <AlertTriangle size={56} className="text-amber-500" />
                            <h2 className="text-3xl font-bold" style={{ color: primaryTextColor }}>Chưa in thêm được</h2>
                            <p className="text-lg" style={{ color: secondaryTextColor }}>
                                Bạn đã thanh toán {formatVnd(inThem.thanhToan.amount)}. Máy in báo: {inThem.loi}
                                <br />Bấm Thử lại, hoặc nhờ nhân viên hỗ trợ.
                            </p>
                            <div className="flex w-full gap-3">
                                <button
                                    type="button"
                                    onClick={() => batDauIn(inThem)}
                                    className="flex-1 rounded-xl bg-[#D5B895] py-4 text-xl font-bold text-white shadow-lg active:scale-95"
                                >
                                    Thử lại
                                </button>
                                <button
                                    type="button"
                                    onClick={resetSession}
                                    className="flex-1 rounded-xl border-2 border-[#D5B895] bg-white py-4 text-xl font-bold active:scale-95"
                                    style={{ color: primaryTextColor }}
                                >
                                    Về trang chủ
                                </button>
                            </div>
                        </>
                    ) : (
                        <>
                            <Loader2 size={56} className="animate-spin" style={{ color: primaryTextColor }} />
                            <p className="text-2xl font-bold" style={{ color: primaryTextColor }}>Đang gửi lệnh in thêm {inThem.lua.soLuong} bản…</p>
                        </>
                    )}
                </div>
            </div>
        );
    }

    return (
        <div
            className="flex h-full w-full flex-col items-center justify-center bg-[#FFF8E7] bg-cover bg-center p-8 font-serif"
            style={nen}
        >
            <div className="flex w-full max-w-4xl flex-col items-center rounded-3xl bg-white/90 p-12 text-center shadow-md">
                <div className="mb-5 flex justify-center">
                    <img
                        src={logoUrl}
                        alt="Tomato Photobooth"
                        className="h-20 w-20 rounded-full object-contain"
                        onError={(e) => {
                            // logo_main có thể là URL không truy cập được trên máy khác -> fallback logo mặc định
                            if (!e.currentTarget.src.endsWith('/logo_tomato.png')) {
                                e.currentTarget.src = '/logo_tomato.png';
                            }
                        }}
                    />
                </div>

                <h2 className="mb-3 text-center text-5xl font-bold uppercase tracking-wide" style={{ color: primaryTextColor }}>
                    {tinhTrangIn ? 'Ảnh online đã có' : 'Ảnh đã sẵn sàng'}
                </h2>
                <p className="mb-8 max-w-xl text-balance text-center text-xl font-semibold leading-relaxed" style={{ color: primaryTextColor }}>
                    Quét QR để mang những khoảnh khắc đáng yêu này về nhé ❤️
                </p>

                {/* QR bên trái, các nút xếp dọc bên phải (cùng cỡ). */}
                <div className="flex w-full items-stretch gap-8">
                    <div className="flex shrink-0 flex-col items-center">
                        <div className="rounded-xl border-2 border-[#D5B895] bg-white p-3 shadow-sm">
                            {viewUrl ? (
                                <div ref={qrRef} />
                            ) : (
                                <div className="flex h-[264px] w-[264px] items-center justify-center rounded bg-[#F6E6C9]/35" style={{ color: `${primaryTextColor}80` }}>
                                    <QrCode size={64} />
                                </div>
                            )}
                        </div>
                        {!viewUrl && (
                            <p className="mt-2 text-sm italic text-red-400">Ảnh chưa sẵn sàng</p>
                        )}
                    </div>

                    <div className="flex min-w-0 flex-1 flex-col gap-3">
                        {tinhTrangIn && (
                            <p role="status" className={`flex items-center justify-center gap-2 rounded-xl px-4 py-3 text-lg font-bold ${tinhTrangIn.loi ? 'bg-red-50 text-red-700' : 'bg-amber-50 text-amber-800'}`}>
                                <AlertTriangle size={24} className="shrink-0" />
                                <span>{tinhTrangIn.loi ? 'Ảnh chưa in được' : 'Ảnh đang chờ máy in'}: {tinhTrangIn.lyDo}. Vui lòng gọi nhân viên.</span>
                            </p>
                        )}
                        {dangInThem.map((l) => (l.lyDo ? (
                            <p key={l.jobId} role="status" className="flex items-center justify-center gap-2 rounded-xl bg-amber-50 px-4 py-3 text-lg font-bold text-amber-800">
                                <AlertTriangle size={24} className="shrink-0" />
                                <span>In thêm {l.trang.lua.soLuong} bản đang chờ máy in: {l.lyDo}. Vui lòng gọi nhân viên.</span>
                            </p>
                        ) : (
                            <p key={l.jobId} role="status" className="flex items-center justify-center gap-2 text-lg font-bold" style={{ color: primaryTextColor }}>
                                <Loader2 size={22} className="animate-spin" /> Đang in thêm {l.trang.lua.soLuong} bản
                            </p>
                        )))}
                        {daInThem && (
                            <p className="flex items-center justify-center gap-2 text-lg font-bold text-green-700">
                                <CheckCircle2 size={22} /> Đã in thêm {daInThem} bản
                            </p>
                        )}
                        {coTichDiem && (
                            <button
                                type="button"
                                onClick={() => setMoTichDiem(true)}
                                className="flex w-full flex-1 items-center justify-center gap-2 rounded-xl border-2 border-[#D5B895] bg-white py-5 text-2xl font-bold shadow-sm transition-none active:scale-95"
                                style={{ color: primaryTextColor }}
                            >
                                <img src="/tich-diem/logo.png" alt="" className="h-7 w-auto" draggable={false} />
                                {daTichDiem ? 'Xem thẻ tích điểm' : 'Tích điểm'}
                            </button>
                        )}
                        {coInThem && !tinhTrangIn?.loi && (
                            <button
                                type="button"
                                onClick={() => { setChon(0); setInThem({ buoc: 'chon' }); }}
                                className="flex w-full flex-1 items-center justify-center gap-2 rounded-xl border-2 border-[#D5B895] bg-white py-5 text-2xl font-bold shadow-sm transition-none active:scale-95"
                                style={{ color: primaryTextColor }}
                            >
                                <Printer size={24} /> In thêm ảnh
                            </button>
                        )}
                        <button
                            type="button"
                            onClick={resetSession}
                            className="flex w-full flex-1 items-center justify-center rounded-xl bg-[#D5B895] py-5 text-2xl font-bold text-white shadow-lg transition-none active:scale-95"
                        >
                            Về trang chủ
                        </button>
                    </div>
                </div>
            </div>
            {moTichDiem && (
                <TichDiemKetQua
                    maLuot={sessionId}
                    mau={primaryTextColor}
                    onDong={() => setMoTichDiem(false)}
                    onDaTich={() => setDaTichDiem(true)}
                />
            )}
        </div>
    );
};

export default Result;
