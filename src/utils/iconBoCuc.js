// Biểu tượng từng bố cục (LAYOUTS[].icon) cho trang quản lý: nhiều bố cục trùng tên ("4 cuts") nên phải có hình mới phân biệt được.
export const iconBoCuc = Object.fromEntries(
    Object.entries(import.meta.glob('../assets/icons/*', { eager: true, query: '?url', import: 'default' }))
        .map(([path, url]) => [path.split('/').pop(), url]),
);
