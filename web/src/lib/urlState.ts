import type { ColorMode } from '../globe/SceneManager';
import type { PanelTab } from '../components/PanelTabs';

/**
 * 可經由網址還原的平台狀態。
 *
 * 目的是讓「你看這顆衛星」這件事能用一條連結傳達。
 * 只收錄能簡潔表達且值得分享的項目 —— 相機角度與時間刻意不納入，
 * 因為它們每一幀都在變，寫進網址只會製造無止盡的歷史紀錄。
 */
export interface UrlState {
  /** 選定衛星的 NORAD 編號。用編號而非目錄索引，因為索引會隨目錄更新而改變。 */
  sat: number | null;
  station: string | null;
  color: ColorMode | null;
  tab: PanelTab | null;
  constellations: string[];
  regimes: string[];
  owners: string[];
  clouds: string[];
}

const EMPTY: UrlState = {
  sat: null,
  station: null,
  color: null,
  tab: null,
  constellations: [],
  regimes: [],
  owners: [],
  clouds: [],
};

const COLOR_MODES: ColorMode[] = ['constellation', 'regime', 'altitude', 'debris'];
const TABS: PanelTab[] = ['telemetry', 'sky', 'passes', 'gnss', 'proximity', 'alerts'];

/** 由目前網址讀出狀態。無法辨識的值一律忽略，不讓壞連結把平台弄壞。 */
export function readUrlState(): UrlState {
  const raw = window.location.hash.replace(/^#\/?/, '');
  if (!raw) return { ...EMPTY };

  const params = new URLSearchParams(raw);
  const list = (key: string) =>
    (params.get(key) ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

  const satRaw = Number(params.get('sat'));
  const color = params.get('color') as ColorMode | null;
  const tab = params.get('tab') as PanelTab | null;

  return {
    sat: Number.isInteger(satRaw) && satRaw > 0 ? satRaw : null,
    station: params.get('station'),
    color: color && COLOR_MODES.includes(color) ? color : null,
    tab: tab && TABS.includes(tab) ? tab : null,
    constellations: list('con'),
    regimes: list('reg'),
    owners: list('own'),
    clouds: list('deb'),
  };
}

/**
 * 把狀態寫回網址。
 *
 * 使用 replaceState 而非 pushState：篩選條件是連續調整的操作，
 * 每動一次就留一筆歷史會讓上一頁按鈕變得完全無法使用。
 */
export function writeUrlState(state: UrlState) {
  const params = new URLSearchParams();

  if (state.sat != null) params.set('sat', String(state.sat));
  if (state.station) params.set('station', state.station);
  if (state.color && state.color !== 'constellation') params.set('color', state.color);
  if (state.tab && state.tab !== 'telemetry') params.set('tab', state.tab);
  if (state.constellations.length) params.set('con', state.constellations.join(','));
  if (state.regimes.length) params.set('reg', state.regimes.join(','));
  if (state.owners.length) params.set('own', state.owners.join(','));
  if (state.clouds.length) params.set('deb', state.clouds.join(','));

  const query = params.toString();
  const next = query ? `#/?${query}` : window.location.pathname;

  if (window.location.hash !== (query ? `#/?${query}` : '')) {
    window.history.replaceState(null, '', next);
  }
}
