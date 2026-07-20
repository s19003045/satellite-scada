import type { CatalogSnapshot, ConjunctionReport } from '../types';

interface Props {
  report: ConjunctionReport | null;
  catalog: CatalogSnapshot;
  thresholdKm: number;
  enabled: boolean;
  onThresholdChange: (km: number) => void;
  onToggle: (enabled: boolean) => void;
  onSelect: (index: number) => void;
}

const THRESHOLDS = [5, 10, 25, 50];

/**
 * 軌道擁擠度篩查。
 *
 * 這一頁刻意不叫「碰撞預警」。它回答的是「此刻有多少物件對彼此距離
 * 低於某個門檻」，用來觀察軌道環境的擁擠程度 —— 不是可據以行動的
 * 接近事件評估。面板上的說明必須把這條界線講清楚。
 */
export default function ProximityPanel({
  report,
  catalog,
  thresholdKm,
  enabled,
  onThresholdChange,
  onToggle,
  onSelect,
}: Props) {
  const name = (i: number) => catalog.satellites[i]?.OBJECT_NAME ?? `#${i}`;

  return (
    <section className="card">
      <div className="card-head">
        <h2>軌道擁擠度篩查</h2>
        {report && <span className="badge">{report.total.toLocaleString()} 對</span>}
      </div>

      <label className="toggle">
        <input
          type="checkbox"
          checked={enabled}
          onChange={(e) => onToggle(e.target.checked)}
        />
        <span>啟用篩查（全目錄兩兩比對，成本較高）</span>
      </label>

      {enabled && (
        <div className="filter-block">
          <span className="filter-label">距離門檻</span>
          <div className="chips">
            {THRESHOLDS.map((km) => (
              <button
                key={km}
                className={`chip ${thresholdKm === km ? 'chip-on' : ''}`}
                onClick={() => onThresholdChange(km)}
              >
                {km} km
              </button>
            ))}
          </div>
        </div>
      )}

      {!enabled && (
        <p className="empty">
          啟用後會以均勻空間網格對全目錄做兩兩距離比對，找出此刻彼此接近的物件。
        </p>
      )}

      {enabled && !report && <p className="empty">正在進行首次篩查…</p>}

      {enabled && report && (
        <>
          <div className="readouts">
            <div className="readout readout-hi">
              <span className="readout-label">接近物件對</span>
              <span className="readout-value">
                {report.total.toLocaleString()}
                <em>&lt; {report.thresholdKm} km</em>
              </span>
            </div>
            <div className="readout">
              <span className="readout-label">篩查耗時</span>
              <span className="readout-value">
                {report.computeMs.toFixed(1)}
                <em>ms</em>
              </span>
            </div>
          </div>

          {report.closest.length > 0 && (
            <>
              <h4 className="section-title">此刻最接近的物件對</h4>
              <ul className="proximity-list">
                {report.closest.slice(0, 10).map((p) => (
                  <li key={`${p.a}-${p.b}`} className="proximity-row">
                    <span className="proximity-dist">{p.distanceKm.toFixed(2)} km</span>
                    <span className="proximity-pair">
                      <button className="link" onClick={() => onSelect(p.a)}>
                        {name(p.a)}
                      </button>
                      <span className="proximity-sep">↔</span>
                      <button className="link" onClick={() => onSelect(p.b)}>
                        {name(p.b)}
                      </button>
                    </span>
                  </li>
                ))}
              </ul>
            </>
          )}

          {report.total === 0 && (
            <p className="empty">此刻沒有任何物件對的距離低於 {report.thresholdKm} km。</p>
          )}

          {report.excludedCoLocated > 0 && (
            <p className="hint">
              已排除 {report.excludedCoLocated.toLocaleString()} 對共用同一組根數的物件。
              太空站的各艙段與停靠其上的太空船各有 NORAD 編號但屬同一結構，
              距離恆為零，列入只會淹沒真正的結果。
            </p>
          )}
        </>
      )}

      <p className="hint">
        這是純幾何的擁擠度指標，<b>不是接近事件評估</b>。真正的評估需要協方差
        資料才能算出碰撞機率，公開目錄並不提供；而 SGP4 對公開根數的位置誤差
        本身就是公里量級，與此處的門檻同一數量級。數值可用來觀察軌道環境有多
        擁擠，不可據以採取任何行動。
      </p>
    </section>
  );
}
