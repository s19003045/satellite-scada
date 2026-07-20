import type { ReactNode } from 'react';

export type PanelTab = 'telemetry' | 'sky' | 'passes' | 'gnss' | 'proximity' | 'alerts';

interface Props {
  active: PanelTab;
  onChange: (tab: PanelTab) => void;
  badges?: Partial<Record<PanelTab, string | number>>;
  children: ReactNode;
}

const TABS: Array<{ key: PanelTab; label: string }> = [
  { key: 'telemetry', label: '遙測' },
  { key: 'sky', label: '天空' },
  { key: 'passes', label: '過境' },
  { key: 'gnss', label: '導航' },
  { key: 'proximity', label: '擁擠度' },
  { key: 'alerts', label: '告警' },
];

/**
 * 右側面板的分頁容器。
 *
 * 四張資訊卡同時展開會遠超過一屏高度，最需要的內容反而被推到摺線以下。
 * 分頁讓每一頁都完整可見，也讓使用者明確知道有哪些資訊可查。
 */
export default function PanelTabs({ active, onChange, badges, children }: Props) {
  return (
    <div className="tabs">
      <div className="tab-bar" role="tablist">
        {TABS.map((t) => (
          <button
            key={t.key}
            role="tab"
            aria-selected={active === t.key}
            className={`tab ${active === t.key ? 'tab-on' : ''}`}
            onClick={() => onChange(t.key)}
          >
            {t.label}
            {badges?.[t.key] != null && <em>{badges[t.key]}</em>}
          </button>
        ))}
      </div>
      <div className="tab-body">{children}</div>
    </div>
  );
}
