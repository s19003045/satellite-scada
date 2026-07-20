import type { CatalogSnapshot } from '../types';
import type { Stats } from '../App';

interface Props {
  catalog: CatalogSnapshot;
  stats: Stats;
}

export default function Header({ catalog, stats }: Props) {
  const epochAgeHours = (Date.now() - Date.parse(catalog.epochSource)) / 3_600_000;

  return (
    <header className="topbar">
      <div className="brand">
        <span className="brand-mark" />
        <div>
          <h1>ORBITAL WATCH</h1>
          <p>全球人造衛星監控平台</p>
        </div>
      </div>

      <div className="topbar-stats">
        <Stat label="在軌追蹤" value={catalog.count.toLocaleString()} unit="顆" />
        <Stat label="目前顯示" value={stats.visible.toLocaleString()} unit="顆" />
        <Stat
          label="根數更新"
          value={epochAgeHours < 1 ? '<1' : epochAgeHours.toFixed(1)}
          unit="小時前"
        />
        <Stat label="資料來源" value="CelesTrak" unit="GP/OMM" />
      </div>
    </header>
  );
}

function Stat({ label, value, unit }: { label: string; value: string; unit: string }) {
  return (
    <div className="stat">
      <span className="stat-label">{label}</span>
      <span className="stat-value">
        {value}
        <em>{unit}</em>
      </span>
    </div>
  );
}
