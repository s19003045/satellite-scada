import { useMemo } from 'react';
import type { Alert } from '../lib/orbital';
import type { CatalogSnapshot } from '../types';

interface Props {
  alerts: Alert[];
  catalog: CatalogSnapshot;
  onSelect: (index: number) => void;
}

const LEVEL_LABEL: Record<Alert['level'], string> = {
  critical: '緊急',
  warning: '警告',
  info: '注意',
};

export default function AlertsPanel({ alerts, catalog, onSelect }: Props) {
  // 告警只有 NORAD 編號，點擊要能跳到目錄索引，這裡建一次對照表即可。
  const indexByNorad = useMemo(() => {
    const map = new Map<number, number>();
    catalog.satellites.forEach((s, i) => map.set(s.NORAD_CAT_ID, i));
    return map;
  }, [catalog]);

  const counts = alerts.reduce<Record<string, number>>((acc, a) => {
    acc[a.level] = (acc[a.level] ?? 0) + 1;
    return acc;
  }, {});

  return (
    <section className="card">
      <div className="card-head">
        <h2>軌道健康告警</h2>
        <span className="badge">{alerts.length}</span>
      </div>

      <div className="alert-summary">
        {(['critical', 'warning', 'info'] as const).map((lvl) => (
          <span key={lvl} className={`alert-pill alert-${lvl}`}>
            {LEVEL_LABEL[lvl]} {counts[lvl] ?? 0}
          </span>
        ))}
      </div>

      {alerts.length === 0 && <p className="empty">目前沒有需要注意的軌道異常。</p>}

      <ul className="alerts">
        {alerts.slice(0, 12).map((a) => {
          const idx = indexByNorad.get(a.noradId);
          return (
            <li key={`${a.noradId}-${a.code}`} className={`alert alert-${a.level}`}>
              <button
                className="alert-btn"
                onClick={() => idx != null && onSelect(idx)}
                disabled={idx == null}
              >
                <span className="alert-name">{a.name}</span>
                <span className="alert-msg">{a.message}</span>
              </button>
            </li>
          );
        })}
      </ul>

      <p className="hint">
        判定依據為軌道根數本身（近地點高度、阻力項 B*、根數年齡），
        不含需要協方差資料的接近事件分析。
      </p>
    </section>
  );
}
