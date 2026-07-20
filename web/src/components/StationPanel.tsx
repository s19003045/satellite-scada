import { DEFAULT_STATIONS } from '../lib/stations';
import { azimuthToCompass, formatDuration } from '../lib/orbital';
import type { GroundStation, PassPrediction } from '../types';

interface Props {
  station: GroundStation;
  onStationChange: (s: GroundStation) => void;
  passes: PassPrediction[] | null;
  loading: boolean;
  hasSelection: boolean;
  satelliteName: string | null;
  onFocusStation: () => void;
}

function describePassVisibility(p: PassPrediction): string {
  if (p.visual && p.visualStart != null && p.visualEnd != null) {
    const from = new Date(p.visualStart).toISOString().slice(11, 19);
    const to = new Date(p.visualEnd).toISOString().slice(11, 19);
    return `肉眼可見 ${from} – ${to}`;
  }
  if (p.reason === 'satellite-eclipsed') return '衛星處於地影，肉眼不可見';
  return '本站天色未暗，肉眼不可見';
}

export default function StationPanel({
  station,
  onStationChange,
  passes,
  loading,
  hasSelection,
  satelliteName,
  onFocusStation,
}: Props) {
  return (
    <section className="card">
      <div className="card-head">
        <h2>地面站過境預報</h2>
        <button className="btn-ghost btn-tiny" onClick={onFocusStation}>
          定位
        </button>
      </div>

      <label className="field">
        <span>觀測站</span>
        <select
          value={station.id}
          onChange={(e) => {
            const next = DEFAULT_STATIONS.find((s) => s.id === e.target.value);
            if (next) onStationChange(next);
          }}
        >
          {DEFAULT_STATIONS.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
      </label>

      <div className="station-meta">
        <span>
          {Math.abs(station.latitude).toFixed(3)}° {station.latitude >= 0 ? 'N' : 'S'}
        </span>
        <span>
          {Math.abs(station.longitude).toFixed(3)}° {station.longitude >= 0 ? 'E' : 'W'}
        </span>
        <span>海拔 {station.height} m</span>
      </div>

      <label className="field">
        <span>最低仰角 {station.minElevation}°</span>
        <input
          type="range"
          min={0}
          max={40}
          step={1}
          value={station.minElevation}
          onChange={(e) =>
            onStationChange({ ...station, minElevation: Number(e.target.value) })
          }
        />
      </label>

      {!hasSelection && (
        <p className="empty">選定一顆衛星後，這裡會列出它未來 24 小時的可見過境。</p>
      )}

      {hasSelection && loading && <p className="empty">正在計算未來 24 小時的過境…</p>}

      {hasSelection && !loading && passes && passes.length === 0 && (
        <p className="empty">
          未來 24 小時內，{satelliteName} 不會以高於 {station.minElevation}° 的仰角
          通過{station.name}上空。
        </p>
      )}

      {hasSelection && !loading && passes && passes.length > 0 && (
        <>
          <p className="hint hint-inline">
            未來 24 小時共 {passes.length} 次過境，其中{' '}
            {passes.filter((p) => p.visual).length} 次肉眼可見
          </p>
          <ul className="passes">
            {passes.slice(0, 8).map((p) => (
              <li key={p.start} className={`pass ${p.visual ? 'pass-visual' : ''}`}>
                <div className="pass-time">
                  <b>{new Date(p.start).toISOString().slice(11, 16)}</b>
                  <span>{new Date(p.start).toISOString().slice(0, 10)}</span>
                </div>
                <div className="pass-detail">
                  <span className="pass-elev">
                    最大仰角 <b>{p.maxElevation.toFixed(1)}°</b>
                  </span>
                  <span>
                    {azimuthToCompass(p.startAzimuth)} 升起 →{' '}
                    {azimuthToCompass(p.endAzimuth)} 落下
                  </span>
                  <span>歷時 {formatDuration(p.durationSeconds)}</span>
                  <span className={`pass-visual-tag pass-${p.reason}`}>
                    {describePassVisibility(p)}
                  </span>
                </div>
              </li>
            ))}
          </ul>
          <p className="hint">
            肉眼可見需同時滿足衛星受陽光照射、且本站太陽仰角低於 −6°（民用曙暮光）。
            不可見的過境仍可用無線電追蹤。
          </p>
        </>
      )}
    </section>
  );
}
