import { useMemo, useRef, useState } from 'react';
import type { CatalogMeta, CatalogSnapshot } from '../types';
import type { Filters } from '../App';
import type { ColorMode } from '../globe/SceneManager';

interface Props {
  catalog: CatalogSnapshot;
  meta: CatalogMeta;
  filters: Filters;
  onFiltersChange: (f: Filters) => void;
  colorMode: ColorMode;
  onColorModeChange: (m: ColorMode) => void;
  indices: number[];
  visibleCount: number;
  selected: number | null;
  onSelect: (index: number) => void;
}

const ROW_HEIGHT = 46;
/** 視窗外多算幾列，快速捲動時才不會看到空白。 */
const OVERSCAN = 8;

const COLOR_MODES: Array<{ key: ColorMode; label: string }> = [
  { key: 'constellation', label: '星座' },
  { key: 'regime', label: '軌道帶' },
  { key: 'altitude', label: '高度' },
  { key: 'debris', label: '碎片雲' },
];

export default function CatalogPanel({
  catalog,
  meta,
  filters,
  onFiltersChange,
  colorMode,
  onColorModeChange,
  indices,
  visibleCount,
  selected,
  onSelect,
}: Props) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(600);

  // 篩選後仍可能有上千筆，只算繪視窗內的列，捲動才不會卡頓。
  const first = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN);
  const visibleRows = Math.ceil(viewportHeight / ROW_HEIGHT) + OVERSCAN * 2;
  const slice = indices.slice(first, first + visibleRows);

  const toggleSet = (set: Set<string>, key: string): Set<string> => {
    const next = new Set(set);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    return next;
  };

  // 擁有者代碼有上百種，多數只有個位數物件。只列出在軌資產最多的幾個，
  // 其餘仍可透過搜尋找到。
  const topOwners = useMemo(
    () =>
      Object.entries(catalog.ownerCounts ?? {})
        .sort((a, b) => b[1] - a[1])
        .slice(0, 10),
    [catalog.ownerCounts],
  );

  const hasActiveFilters =
    filters.constellations.size > 0 ||
    filters.regimes.size > 0 ||
    filters.owners.size > 0 ||
    filters.objectTypes.size > 0 ||
    filters.debrisClouds.size > 0 ||
    filters.search.length > 0;

  return (
    <section className="card card-grow">
      <div className="card-head">
        <h2>軌道目錄</h2>
        <span className="badge">{visibleCount.toLocaleString()} 顆符合</span>
      </div>

      <input
        className="search"
        type="search"
        placeholder="搜尋名稱、NORAD 編號或國際編號…"
        value={filters.search}
        onChange={(e) => onFiltersChange({ ...filters, search: e.target.value })}
      />

      <div className="filter-block">
        <span className="filter-label">著色依據</span>
        <div className="chips">
          {COLOR_MODES.map((m) => (
            <button
              key={m.key}
              className={`chip ${colorMode === m.key ? 'chip-on' : ''}`}
              onClick={() => onColorModeChange(m.key)}
            >
              {m.label}
            </button>
          ))}
        </div>
      </div>

      <div className="filter-block">
        <span className="filter-label">星座</span>
        <div className="chips">
          {meta.constellations.map((c) => {
            const count = catalog.counts[c.key] ?? 0;
            if (count === 0) return null;
            const on = filters.constellations.has(c.key);
            return (
              <button
                key={c.key}
                className={`chip chip-dot ${on ? 'chip-on' : ''}`}
                style={{ '--dot': c.color } as React.CSSProperties}
                onClick={() =>
                  onFiltersChange({
                    ...filters,
                    constellations: toggleSet(filters.constellations, c.key),
                  })
                }
                title={`${count.toLocaleString()} 顆`}
              >
                {c.label}
                <em>{count.toLocaleString()}</em>
              </button>
            );
          })}
        </div>
      </div>

      <div className="filter-block">
        <span className="filter-label">軌道帶</span>
        <div className="chips">
          {Object.entries(meta.regimes)
            .filter(([key]) => (catalog.regimeCounts[key] ?? 0) > 0)
            .map(([key, r]) => {
              const on = filters.regimes.has(key);
              return (
                <button
                  key={key}
                  className={`chip chip-dot ${on ? 'chip-on' : ''}`}
                  style={{ '--dot': r.color } as React.CSSProperties}
                  onClick={() =>
                    onFiltersChange({ ...filters, regimes: toggleSet(filters.regimes, key) })
                  }
                >
                  {key}
                  <em>{(catalog.regimeCounts[key] ?? 0).toLocaleString()}</em>
                </button>
              );
            })}
        </div>
      </div>

      <div className="filter-block">
        <span className="filter-label">擁有者</span>
        <div className="chips">
          {topOwners.map(([code, count]) => {
            const on = filters.owners.has(code);
            return (
              <button
                key={code}
                className={`chip ${on ? 'chip-on' : ''}`}
                onClick={() =>
                  onFiltersChange({ ...filters, owners: toggleSet(filters.owners, code) })
                }
                title={code}
              >
                {meta.owners[code] ?? code}
                <em>{count.toLocaleString()}</em>
              </button>
            );
          })}
        </div>
      </div>

      {meta.debrisClouds.some((c) => (catalog.cloudCounts[c.key] ?? 0) > 0) && (
        <div className="filter-block">
          <span className="filter-label">碎片雲</span>
          <div className="chips">
            {meta.debrisClouds
              .filter((c) => (catalog.cloudCounts[c.key] ?? 0) > 0)
              .map((c) => {
                const on = filters.debrisClouds.has(c.key);
                return (
                  <button
                    key={c.key}
                    className={`chip chip-dot ${on ? 'chip-on' : ''}`}
                    style={{ '--dot': c.color } as React.CSSProperties}
                    onClick={() =>
                      onFiltersChange({
                        ...filters,
                        debrisClouds: toggleSet(filters.debrisClouds, c.key),
                      })
                    }
                    title={c.event}
                  >
                    {c.label}
                    <em>{(catalog.cloudCounts[c.key] ?? 0).toLocaleString()}</em>
                  </button>
                );
              })}
          </div>
        </div>
      )}

      <div className="filter-block">
        <span className="filter-label">物件類型</span>
        <div className="chips">
          {Object.entries(meta.objectTypes)
            .filter(([key]) => (catalog.typeCounts[key] ?? 0) > 0)
            .map(([key, t]) => {
              const on = filters.objectTypes.has(key);
              return (
                <button
                  key={key}
                  className={`chip chip-dot ${on ? 'chip-on' : ''}`}
                  style={{ '--dot': t.color } as React.CSSProperties}
                  onClick={() =>
                    onFiltersChange({
                      ...filters,
                      objectTypes: toggleSet(filters.objectTypes, key),
                    })
                  }
                >
                  {t.label}
                  <em>{(catalog.typeCounts[key] ?? 0).toLocaleString()}</em>
                </button>
              );
            })}
        </div>
      </div>

      {hasActiveFilters && (
        <button
          className="btn-ghost btn-block"
          onClick={() =>
            onFiltersChange({
              search: '',
              constellations: new Set(),
              regimes: new Set(),
              owners: new Set(),
              objectTypes: new Set(),
              debrisClouds: new Set(),
              includeUnclassified: true,
            })
          }
        >
          清除所有篩選
        </button>
      )}

      <div
        className="list"
        ref={scrollRef}
        onScroll={(e) => {
          setScrollTop(e.currentTarget.scrollTop);
          setViewportHeight(e.currentTarget.clientHeight);
        }}
      >
        <div style={{ height: indices.length * ROW_HEIGHT, position: 'relative' }}>
          {slice.map((satIndex, i) => {
            const rec = catalog.satellites[satIndex];
            const meta2 = rec.constellation
              ? meta.constellations.find((c) => c.key === rec.constellation)
              : null;
            return (
              <button
                key={satIndex}
                className={`row ${selected === satIndex ? 'row-on' : ''}`}
                style={{
                  position: 'absolute',
                  top: (first + i) * ROW_HEIGHT,
                  height: ROW_HEIGHT,
                }}
                onClick={() => onSelect(satIndex)}
              >
                <span
                  className="row-dot"
                  style={{ background: meta2?.color ?? '#5b6478' }}
                />
                <span className="row-main">
                  <span className="row-name">{rec.OBJECT_NAME}</span>
                  <span className="row-sub">
                    {rec.NORAD_CAT_ID} · {rec.regime}
                    {meta2 ? ` · ${meta2.label}` : ''}
                  </span>
                </span>
              </button>
            );
          })}
        </div>
        {indices.length === 0 && <p className="empty">沒有符合條件的衛星</p>}
        {visibleCount > indices.length && (
          <p className="empty">
            清單顯示前 {indices.length.toLocaleString()} 筆，
            地球上仍完整呈現全部 {visibleCount.toLocaleString()} 顆
          </p>
        )}
      </div>
    </section>
  );
}
