// Hỏi - đáp với một web worker: gửi { id, ...du }, worker trả { id, ... } hoặc { id, loi }.
/** `taoWorker()` tạo worker khi cần, tạo lại nếu nó chết hoặc kẹt quá `hanMs`. Trả hàm goi(du, [đối tượng chuyển hẳn sang worker]) ->
 *  Promise; lỗi có workerHong = true khi chính worker hỏng, không có = chỉ việc đó hỏng. `nghiMs` > 0: hết việc chừng đó thì tắt worker,
 *  trả bộ nhớ (vùng nhớ card đồ hoạ của một worker chỉ được trả khi nó tắt). */
export function taoGoi(taoWorker, hanMs, nghiMs = 0) {
    let worker = null;
    let henNghi = null;
    let soViec = 0;
    const dangCho = new Map();
    const tat = () => {
        try { worker?.terminate(); } catch { /* bỏ qua */ }
        worker = null;
    };
    const bo = (lyDo) => {
        tat();
        dangCho.forEach((v) => { clearTimeout(v.hen); v.reject(Object.assign(new Error(lyDo), { workerHong: true })); });
        dangCho.clear();
    };
    const lay = () => {
        if (worker) return worker;
        worker = taoWorker();
        worker.onmessage = ({ data }) => {
            const viec = dangCho.get(data.id);
            if (!viec) return;
            dangCho.delete(data.id);
            clearTimeout(viec.hen);
            if (nghiMs && !dangCho.size) henNghi = setTimeout(tat, nghiMs);
            if (data.loi) viec.reject(new Error(data.loi));
            else viec.resolve(data);
        };
        worker.onerror = (ev) => bo(`Worker ảnh hỏng: ${ev?.message || ''}`);
        return worker;
    };
    return (du, chuyen = []) => new Promise((resolve, reject) => {
        clearTimeout(henNghi);
        const w = lay();
        soViec += 1;
        const id = soViec;
        const hen = setTimeout(() => bo('Worker ảnh quá giờ'), hanMs);
        dangCho.set(id, { resolve, reject, hen });
        w.postMessage({ ...du, id }, chuyen);
    });
}
