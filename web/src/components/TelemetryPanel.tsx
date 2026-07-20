import { deriveElements } from '../lib/orbital';
import type { CatalogMeta, SatelliteRecord } from '../types';
import type { Telemetry } from '../App';

interface Props {
  record: SatelliteRecord | null;
  telemetry: Telemetry | null;
  meta: CatalogMeta;
  onFocus: () => void;
  onClear: () => void;
  following: boolean;
  onToggleFollow: () => void;
}

export default function TelemetryPanel({
  record,
  telemetry,
  meta,
  onFocus,
  onClear,
  following,
  onToggleFollow,
}: Props) {
  if (!record) {
    return (
      <section className="card">
        <div className="card-head">
          <h2>目標遙測</h2>
        </div>
        <p className="empty">
          在地球上點選任一衛星，或從左側目錄挑選，即可檢視即時軌道遙測。
        </p>
      </section>
    );
  }

  const d = deriveElements(record);
  const constellation = record.constellation
    ? meta.constellations.find((c) => c.key === record.constellation)
    : null;
  const regime = meta.regimes[record.regime];

  // 根數越舊，SGP4 外推誤差越大，這件事必須讓操作人員看得到。
  const staleness =
    d.epochAgeDays > 14 ? 'bad' : d.epochAgeDays > 5 ? 'warn' : 'ok';

  return (
    <section className="card">
      <div className="card-head">
        <h2>目標遙測</h2>
        <button className="btn-ghost btn-tiny" onClick={onClear}>
          取消選取
        </button>
      </div>

      <div className="target">
        <h3>{record.OBJECT_NAME}</h3>
        <div className="tag-row">
          <span className="tag">NORAD {record.NORAD_CAT_ID}</span>
          <span className="tag">{record.OBJECT_ID}</span>
          {constellation && (
            <span className="tag" style={{ borderColor: constellation.color, color: constellation.color }}>
              {constellation.label}
            </span>
          )}
          {regime && (
            <span className="tag" style={{ borderColor: regime.color, color: regime.color }}>
              {regime.label}
            </span>
          )}
          {record.owner && <span className="tag">{meta.owners[record.owner] ?? record.owner}</span>}
        </div>
      </div>

      {(record.launchDate || record.rcs != null) && (
        <div className="identity">
          {record.launchDate && (
            <div className="identity-item">
              <span>發射日期</span>
              <b>{record.launchDate}</b>
            </div>
          )}
          {record.launchSite && (
            <div className="identity-item">
              <span>發射場地</span>
              <b>{meta.launchSites[record.launchSite] ?? record.launchSite}</b>
            </div>
          )}
          {record.rcs != null && (
            <div className="identity-item">
              <span>雷達截面積</span>
              <b>
                {record.rcs.toFixed(2)} m² · {rcsSizeLabel(record.rcs)}
              </b>
            </div>
          )}
        </div>
      )}

      <div className="readouts">
        <Readout
          label="緯度"
          value={Number.isFinite(telemetry?.latitude) ? formatLat(telemetry!.latitude) : '—'}
        />
        <Readout
          label="經度"
          value={Number.isFinite(telemetry?.longitude) ? formatLon(telemetry!.longitude) : '—'}
        />
        <Readout label="高度" value={num(telemetry?.altitudeKm, 1)} unit="km" emphasis />
        <Readout label="軌道速度" value={num(telemetry?.speedKmS, 3)} unit="km/s" emphasis />
      </div>

      <h4 className="section-title">軌道根數</h4>
      <div className="readouts readouts-dense">
        <Readout label="週期" value={num(d.periodMinutes, 2)} unit="分" />
        <Readout label="傾角" value={num(record.INCLINATION, 3)} unit="°" />
        <Readout label="離心率" value={num(record.ECCENTRICITY, 6)} />
        <Readout label="遠地點" value={num(d.apogeeKm, 1)} unit="km" />
        <Readout label="近地點" value={num(d.perigeeKm, 1)} unit="km" />
        <Readout label="半長軸" value={num(d.semiMajorAxisKm, 1)} unit="km" />
        <Readout label="升交點赤經" value={num(record.RA_OF_ASC_NODE, 3)} unit="°" />
        <Readout label="近地點幅角" value={num(record.ARG_OF_PERICENTER, 3)} unit="°" />
        <Readout label="平近點角" value={num(record.MEAN_ANOMALY, 3)} unit="°" />
        <Readout label="平均運動" value={num(record.MEAN_MOTION, 6)} unit="圈/日" />
        <Readout label="阻力項 B*" value={num(record.BSTAR, 3, 'exp')} />
        <Readout label="累計圈數" value={record.REV_AT_EPOCH?.toLocaleString() ?? '—'} />
      </div>

      <div className={`epoch epoch-${staleness}`}>
        <span>根數曆元</span>
        <b>{record.EPOCH.slice(0, 19).replace('T', ' ')} UTC</b>
        <span>
          {d.epochAgeDays < 0
            ? '曆元在未來'
            : `${d.epochAgeDays.toFixed(2)} 天前`}
        </span>
      </div>

      <div className="target-actions">
        <button className="btn-ghost" onClick={onFocus}>
          鏡頭移至此目標
        </button>
        <button
          className={following ? 'btn-primary btn-on' : 'btn-primary'}
          onClick={onToggleFollow}
        >
          {following ? '跟隨中 — 點擊解除' : '鎖定跟隨'}
        </button>
      </div>
      {following && (
        <p className="hint">
          相機已綁定到此目標的參考框架，拖曳與縮放會繞著它進行。
        </p>
      )}
    </section>
  );
}

function Readout({
  label,
  value,
  unit,
  emphasis,
}: {
  label: string;
  value: string;
  unit?: string;
  emphasis?: boolean;
}) {
  return (
    <div className={`readout ${emphasis ? 'readout-hi' : ''}`}>
      <span className="readout-label">{label}</span>
      <span className="readout-value">
        {value}
        {unit && <em>{unit}</em>}
      </span>
    </div>
  );
}

function formatLat(v: number): string {
  return `${Math.abs(v).toFixed(4)}° ${v >= 0 ? 'N' : 'S'}`;
}

function formatLon(v: number): string {
  return `${Math.abs(v).toFixed(4)}° ${v >= 0 ? 'E' : 'W'}`;
}

/**
 * 依雷達截面積歸類物件大小。
 * 分界沿用 SATCAT 的慣例：小於 0.1 m² 為小型，大於 1 m² 為大型。
 */
function rcsSizeLabel(rcs: number): string {
  if (rcs < 0.1) return '小型';
  if (rcs <= 1) return '中型';
  return '大型';
}

/**
 * 安全的數值格式化。
 *
 * 目錄裡偶爾會有欄位缺漏或算出 NaN 的物件，監控台不該因為單一筆壞資料
 * 就整片空白 —— 該欄顯示「—」，其餘讀數照常運作。
 */
function num(v: number | undefined | null, digits: number, mode: 'fixed' | 'exp' = 'fixed'): string {
  if (typeof v !== 'number' || !Number.isFinite(v)) return '—';
  return mode === 'exp' ? v.toExponential(digits) : v.toFixed(digits);
}
