import { formatClock } from '../lib/orbital';
import type { Stats } from '../App';

interface Props {
  clockMs: number;
  multiplier: number;
  paused: boolean;
  stats: Stats;
  onMultiplierChange: (m: number) => void;
  onTogglePause: () => void;
  onReset: () => void;
  onHome: () => void;
}

/** 時間倍率檔位。到 3600 倍時一秒等於一小時，適合觀察軌道面的進動。 */
const SPEEDS = [1, 10, 60, 300, 1800, 3600];

export default function TimeBar({
  clockMs,
  multiplier,
  paused,
  stats,
  onMultiplierChange,
  onTogglePause,
  onReset,
  onHome,
}: Props) {
  return (
    <footer className="timebar">
      <div className="timebar-group">
        <button className="btn-icon" onClick={onTogglePause} title={paused ? '繼續' : '暫停'}>
          {paused ? '▶' : '❚❚'}
        </button>
        <div className="clock">
          <span className="clock-value">{formatClock(clockMs)}</span>
          <span className="clock-zone">UTC</span>
        </div>
        <button className="btn-ghost" onClick={onReset}>
          回到現在
        </button>
      </div>

      <div className="timebar-group speeds">
        <span className="timebar-label">時間倍率</span>
        {SPEEDS.map((s) => (
          <button
            key={s}
            className={`chip ${multiplier === s ? 'chip-on' : ''}`}
            onClick={() => onMultiplierChange(s)}
          >
            {s}×
          </button>
        ))}
      </div>

      <div className="timebar-group">
        <span className="telemetry-chip">
          SGP4 <b>{stats.computeMs.toFixed(1)}</b> ms/幀
        </span>
        <span className="telemetry-chip">
          更新 <b>{stats.fps}</b> Hz
        </span>
        <button className="btn-ghost" onClick={onHome}>
          全域視角
        </button>
      </div>
    </footer>
  );
}
