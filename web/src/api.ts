import type { CatalogSnapshot, CatalogMeta } from './types';

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(`${url} 回應 ${res.status}${detail ? `：${detail.slice(0, 200)}` : ''}`);
  }
  return res.json() as Promise<T>;
}

export const fetchCatalog = () => getJson<CatalogSnapshot>('/api/catalog');
export const fetchMeta = () => getJson<CatalogMeta>('/api/meta');
