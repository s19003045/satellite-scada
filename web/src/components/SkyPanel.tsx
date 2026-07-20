import type { GroundStation } from '../types';
import type { Stats, Telemetry } from '../App';

interface Props {
  station: GroundStation;
  stats: Stats;
  telemetry: Telemetry | null;
  satelliteName: string | null;
  showEclipse: boolean;
  stationVisibleOnly: boolean;
  onToggleEclipse: (v: boolean) => void;
  onToggleStationOnly: (v: boolean) => void;
}

/**
 * 觀測站的即時天空狀態。
 *
 * 視線角與地影都是每幀批次計算的一部分，因此這裡的數字是真正即時的 ——
 * 不是預先算好的排程，而是此刻天空的實際情形。
 */
export default function SkyPanel({
  station,
  stats,
  telemetry,
  satelliteName,
  showEclipse,
  stationVisibleOnly,
  onToggleEclipse,
  onToggleStationOnly,
}: Props) {
  const sunlitPct = stats.tracked > 0 ? (stats.sunlit / stats.tracked) * 100 : 0;

  return (
    <section className="card">
      <div className="card-head">
        <h2>即時天空狀態</h2>
        <span className="badge">{station.name}</span>
      </div>

      <div className="readouts">
        <div className="readout readout-hi">
          <span className="readout-label">此刻上空</span>
          <span className="readout-value">
            {stats.visibleFromStation.toLocaleString()}
            <em>顆 ≥{station.minElevation}°</em>
          </span>
        </div>
        <div className="readout">
          <span className="readout-label">受陽光照射</span>
          <span className="readout-value">
            {stats.sunlit.toLocaleString()}
            <em>{sunlitPct.toFixed(0)}%</em>
          </span>
        </div>
      </div>

      {telemetry && satelliteName && (
        <div className="sky-target">
          <div className="sky-target-head">
            <span>{satelliteName}</span>
            <EclipseBadge shadowFraction={telemetry.shadowFraction} />
          </div>
          <div className="sky-target-grid">
            <span>方位</span>
            <b>{telemetry.azimuth.toFixed(1)}°</b>
            <span>仰角</span>
            <b className={telemetry.elevation >= station.minElevation ? 'above' : ''}>
              {telemetry.elevation.toFixed(1)}°
            </b>
            <span>斜距</span>
            <b>{telemetry.rangeKm.toFixed(0)} km</b>
          </div>
          <p className="sky-verdict">
            {describeVisibility(telemetry, station.minElevation)}
          </p>
        </div>
      )}

      <label className="toggle">
        <input
          type="checkbox"
          checked={showEclipse}
          onChange={(e) => onToggleEclipse(e.target.checked)}
        />
        <span>地影中的衛星畫暗</span>
      </label>

      <label className="toggle">
        <input
          type="checkbox"
          checked={stationVisibleOnly}
          onChange={(e) => onToggleStationOnly(e.target.checked)}
        />
        <span>只顯示此刻在本站上空的衛星</span>
      </label>
    </section>
  );
}

function EclipseBadge({ shadowFraction }: { shadowFraction: number }) {
  if (shadowFraction >= 0.999) {
    return <span className="eclipse-badge eclipse-umbra">本影</span>;
  }
  if (shadowFraction > 0.001) {
    return <span className="eclipse-badge eclipse-penumbra">半影</span>;
  }
  return <span className="eclipse-badge eclipse-lit">受照</span>;
}

/**
 * 綜合仰角與受照狀態給出人話結論。
 *
 * 地平線以上只代表幾何上連得到線；肉眼看得見還需要衛星本身受陽光照射。
 * 這兩件事分開講，操作人員才不會把「可追蹤」誤當成「看得到」。
 */
function describeVisibility(t: Telemetry, minElevation: number): string {
  if (t.elevation < 0) return '位於地平線以下，本站此刻無法觀測。';
  if (t.elevation < minElevation) {
    return `僅在地平線上 ${t.elevation.toFixed(1)}°，低於本站 ${minElevation}° 的門檻。`;
  }
  if (t.shadowFraction >= 0.999) {
    return '在本站上空，但位於地球本影中，肉眼不可見（無線電追蹤不受影響）。';
  }
  if (t.shadowFraction > 0.001) {
    return '在本站上空且位於半影中，亮度顯著減弱。';
  }
  return '在本站上空且受陽光照射 — 若當地天色夠暗，肉眼有機會看見。';
}
