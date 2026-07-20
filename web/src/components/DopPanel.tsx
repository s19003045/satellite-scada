import { dopGrade, type DopResult } from '../lib/dop';
import type { GroundStation } from '../types';

export interface ConstellationDop {
  key: string;
  label: string;
  color: string;
  visible: number;
  dop: DopResult | null;
}

interface Props {
  station: GroundStation;
  combined: DopResult | null;
  perConstellation: ConstellationDop[];
}

/**
 * 導航星座的幾何品質。
 *
 * 這裡回答的是導航接收機真正關心的問題：此刻本站頭頂的衛星幾何，
 * 能支撐多好的定位精度？以及多星座合解比單一星座好多少？
 */
export default function DopPanel({ station, combined, perConstellation }: Props) {
  const totalVisible = perConstellation.reduce((sum, c) => sum + c.visible, 0);

  return (
    <section className="card">
      <div className="card-head">
        <h2>導航星座幾何</h2>
        <span className="badge">{station.name}</span>
      </div>

      {combined ? (
        <>
          <div className="dop-hero">
            <div>
              <span className="readout-label">位置精度因子 PDOP</span>
              <span className={`dop-value tone-${dopGrade(combined.pdop).tone}`}>
                {combined.pdop.toFixed(2)}
                <em>{dopGrade(combined.pdop).label}</em>
              </span>
            </div>
            <div className="dop-count">
              <b>{totalVisible}</b>
              <span>顆可用</span>
            </div>
          </div>

          <div className="readouts readouts-dense">
            <Readout label="水平 HDOP" value={combined.hdop.toFixed(2)} />
            <Readout label="垂直 VDOP" value={combined.vdop.toFixed(2)} />
            <Readout label="幾何 GDOP" value={combined.gdop.toFixed(2)} />
            <Readout label="時間 TDOP" value={combined.tdop.toFixed(2)} />
          </div>
        </>
      ) : (
        <p className="empty">
          此刻本站上空的導航衛星不足四顆，或幾何條件過差，無法解算定位。
        </p>
      )}

      <h4 className="section-title">各星座單獨解算</h4>
      <ul className="dop-list">
        {perConstellation.map((c) => (
          <li key={c.key} className="dop-row">
            <span className="row-dot" style={{ background: c.color }} />
            <span className="dop-name">{c.label}</span>
            <span className="dop-visible">{c.visible} 顆</span>
            <span className={`dop-pdop ${c.dop ? `tone-${dopGrade(c.dop.pdop).tone}` : 'tone-poor'}`}>
              {c.dop ? c.dop.pdop.toFixed(2) : '不足'}
            </span>
          </li>
        ))}
      </ul>

      <p className="hint">
        DOP 描述衛星在天空中的散布幾何對定位精度的放大倍率，數值越小越好。
        多星座合解通常明顯優於任一單獨星座 —— 這正是現代接收機同時接收
        多個系統的原因。門檻採用本站設定的最低仰角 {station.minElevation}°。
      </p>
    </section>
  );
}

function Readout({ label, value }: { label: string; value: string }) {
  return (
    <div className="readout">
      <span className="readout-label">{label}</span>
      <span className="readout-value">{value}</span>
    </div>
  );
}
