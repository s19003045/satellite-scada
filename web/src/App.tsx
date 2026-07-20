import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { JulianDate } from 'cesium';

import { fetchCatalog, fetchMeta } from './api';
import { SceneManager, type ColorMode } from './globe/SceneManager';
import { PropagatorClient } from './lib/propagatorClient';
import { deriveElements, evaluateAlerts, type Alert } from './lib/orbital';
import { DEFAULT_STATIONS } from './lib/stations';
import { readUrlState, writeUrlState } from './lib/urlState';
import type {
  CatalogMeta,
  CatalogSnapshot,
  ConjunctionReport,
  GroundStation,
  PassPrediction,
  SatelliteDetail,
  SatelliteRecord,
} from './types';

import CatalogPanel from './components/CatalogPanel';
import TelemetryPanel from './components/TelemetryPanel';
import StationPanel from './components/StationPanel';
import SkyPanel from './components/SkyPanel';
import AlertsPanel from './components/AlertsPanel';
import TimeBar from './components/TimeBar';
import Header from './components/Header';
import PanelTabs, { type PanelTab } from './components/PanelTabs';
import DopPanel, { type ConstellationDop } from './components/DopPanel';
import ProximityPanel from './components/ProximityPanel';
import { computeDop, type DopObservation, type DopResult } from './lib/dop';

/** 提供定位服務的四大全球導航星座。 */
const GNSS_KEYS = ['gps', 'glonass', 'galileo', 'beidou'] as const;

export interface Telemetry {
  latitude: number;
  longitude: number;
  altitudeKm: number;
  speedKmS: number;
  /** 0 = 完全受照，1 = 本影。決定此刻肉眼是否可能看見。 */
  shadowFraction: number;
  azimuth: number;
  elevation: number;
  rangeKm: number;
}

export interface Stats {
  tracked: number;
  visible: number;
  computeMs: number;
  fps: number;
  /** 此刻位於觀測站上空的衛星數。 */
  visibleFromStation: number;
  /** 此刻受陽光照射的衛星數。 */
  sunlit: number;
}

export interface Filters {
  search: string;
  constellations: Set<string>;
  regimes: Set<string>;
  owners: Set<string>;
  objectTypes: Set<string>;
  debrisClouds: Set<string>;
  includeUnclassified: boolean;
}

const INITIAL_FILTERS: Filters = {
  search: '',
  constellations: new Set(),
  regimes: new Set(),
  owners: new Set(),
  objectTypes: new Set(),
  debrisClouds: new Set(),
  includeUnclassified: true,
};

export default function App() {
  const containerRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<SceneManager | null>(null);
  const propagatorRef = useRef<PropagatorClient | null>(null);
  /**
   * 每幀的純量指標。刻意不進 React state —— 每秒十餘次的重繪會吃光效能餘裕。
   * 只留數字：TypedArray 在下一次請求時會被交還給 Worker，事後讀取會拿到空值。
   */
  const frameStatsRef = useRef<{
    count: number;
    computeMs: number;
    visibleFromStation: number;
    sunlit: number;
    detail: SatelliteDetail | null;
    observerSunElevation: number;
  }>({
    count: 0,
    computeMs: 0,
    visibleFromStation: 0,
    sunlit: 0,
    detail: null,
    observerSunElevation: 0,
  });
  /** 實際完成的傳播幀數。要量的是軌道解算的更新率，不是介面的取樣率。 */
  const frameCountRef = useRef(0);

  const [catalog, setCatalog] = useState<CatalogSnapshot | null>(null);
  const [meta, setMeta] = useState<CatalogMeta | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadingStage, setLoadingStage] = useState('正在連線至軌道資料源…');

  const [selected, setSelected] = useState<number | null>(null);
  const [filters, setFilters] = useState<Filters>(INITIAL_FILTERS);
  const [colorMode, setColorMode] = useState<ColorMode>('constellation');

  const [station, setStation] = useState<GroundStation>(DEFAULT_STATIONS[0]);
  const [passes, setPasses] = useState<PassPrediction[] | null>(null);
  const [passesLoading, setPassesLoading] = useState(false);

  const [telemetry, setTelemetry] = useState<Telemetry | null>(null);
  const [stats, setStats] = useState<Stats>({
    tracked: 0,
    visible: 0,
    computeMs: 0,
    fps: 0,
    visibleFromStation: 0,
    sunlit: 0,
  });
  const [showEclipse, setShowEclipse] = useState(true);
  const [stationVisibleOnly, setStationVisibleOnly] = useState(false);
  const [detail, setDetail] = useState<SatelliteDetail | null>(null);
  const [observerSunElevation, setObserverSunElevation] = useState(0);
  /** 都卜勒計算所用的下行頻率，預設為業餘衛星常用的 UHF 頻段。 */
  const [frequencyMHz, setFrequencyMHz] = useState(437.5);
  const [activeTab, setActiveTab] = useState<PanelTab>('telemetry');
  const [dop, setDop] = useState<{
    combined: DopResult | null;
    perConstellation: ConstellationDop[];
  }>({ combined: null, perConstellation: [] });
  /**
   * 開啟頁面當下的網址狀態。
   *
   * 必須在第一次算繪就讀走：寫回網址的 effect 會在目錄載入時以預設狀態觸發，
   * 若等到非同步流程結束才讀，連結帶進來的參數早已被覆寫掉。
   */
  const initialUrlRef = useRef(readUrlState());
  /** 尚未完成還原前不寫回網址，避免預設值蓋掉連結內容。 */
  const restoredRef = useRef(false);

  const [following, setFollowing] = useState(false);
  const [conjunctions, setConjunctions] = useState<ConjunctionReport | null>(null);
  const [proximityEnabled, setProximityEnabled] = useState(false);
  const [proximityThresholdKm, setProximityThresholdKm] = useState(10);
  const [clockMs, setClockMs] = useState(() => Date.now());
  const [multiplier, setMultiplier] = useState(1);
  const [paused, setPaused] = useState(false);

  // --- 載入目錄並啟動場景 ---------------------------------------------------
  useEffect(() => {
    let cancelled = false;

    (async () => {
      try {
        setLoadingStage('正在取得全球軌道目錄…');
        const [metaData, catalogData] = await Promise.all([fetchMeta(), fetchCatalog()]);
        if (cancelled) return;

        setMeta(metaData);
        setCatalog(catalogData);
        setLoadingStage(`正在初始化 ${catalogData.count.toLocaleString()} 顆衛星的軌道模型…`);

        const propagator = new PropagatorClient();
        propagatorRef.current = propagator;
        const ready = await propagator.init(catalogData.satellites);
        if (cancelled) return;

        setLoadingStage('正在建立太空視角…');
        const scene = new SceneManager(containerRef.current!, {
          onPick: (index) => setSelected(index),
        });
        sceneRef.current = scene;

        const constellationColors = Object.fromEntries(
          metaData.constellations.map((c) => [c.key, c.color]),
        );
        const regimeColors = Object.fromEntries(
          Object.entries(metaData.regimes).map(([k, v]) => [k, v.color]),
        );
        const cloudColors = Object.fromEntries(
          metaData.debrisClouds.map((c) => [c.key, c.color]),
        );
        scene.setCatalog(catalogData.satellites, constellationColors, regimeColors, cloudColors);
        scene.setGroundStation(station);

        // Cesium 時鐘是模擬時間的唯一來源，傳播器向它取值而非自己計時。
        propagator.getTime = () => JulianDate.toDate(scene.viewer.clock.currentTime).getTime();
        propagator.setStation(station);

        let framesSeen = 0;
        propagator.onFrame((frame) => {
          frameStatsRef.current.count = frame.count;
          frameStatsRef.current.computeMs = frame.computeMs;
          frameStatsRef.current.visibleFromStation = frame.visibleFromStation;
          frameStatsRef.current.sunlit = frame.sunlitCount;
          frameStatsRef.current.detail = frame.detail;
          frameStatsRef.current.observerSunElevation = frame.observerSunElevation;
          frameCountRef.current += 1;
          scene.applyFrame(frame);
          // 篩查只在特定幀執行，有結果才更新，否則會把畫面清空。
          if (frame.conjunctions) setConjunctions(frame.conjunctions);

          // 累積幾幀後回報自我檢測結果，供無頭驗收腳本確認整條資料流真的活著。
          framesSeen += 1;
          if (framesSeen === 20) {
            let valid = 0;
            for (let i = 0; i < frame.count; i += 1) valid += frame.valid[i];
            window.__SCADA_REPORT__ = {
              catalogCount: catalogData.count,
              propagated: frame.count,
              validPositions: valid,
              sgp4ComputeMs: Number(frame.computeMs.toFixed(2)),
              sunlit: frame.sunlitCount,
              eclipsed: frame.count - frame.sunlitCount,
              visibleFromStation: frame.visibleFromStation,
              canvasWidth: scene.viewer.scene.canvas.width,
              canvasHeight: scene.viewer.scene.canvas.height,
              primitiveCollections: scene.viewer.scene.primitives.length,
            };
            window.__SCADA_READY__ = true;
          }
        });
        propagator.start();

        // 診斷掛勾：讓驗收腳本與現場除錯能直接查詢執行期狀態。
        window.__SCADA_DEBUG__ = () => ({
          frames: frameCountRef.current,
          frameCount: frameStatsRef.current.count,
          sceneIsCurrent: sceneRef.current === scene,
          sampleState: scene.getState(0),
        });

        setStats((s) => ({ ...s, tracked: ready.count, visible: ready.count }));
        setLoadingStage('');

        // 還原網址帶來的狀態。以 NORAD 編號查找而非索引，因為索引會隨目錄更新改變。
        const url = initialUrlRef.current;
        if (url.color) setColorMode(url.color);
        if (url.tab) setActiveTab(url.tab);
        if (url.station) {
          const found = DEFAULT_STATIONS.find((s) => s.id === url.station);
          if (found) setStation(found);
        }
        if (
          url.constellations.length ||
          url.regimes.length ||
          url.owners.length ||
          url.clouds.length
        ) {
          setFilters((f) => ({
            ...f,
            constellations: new Set(url.constellations),
            regimes: new Set(url.regimes),
            owners: new Set(url.owners),
            debrisClouds: new Set(url.clouds),
          }));
        }
        if (url.sat != null) {
          const index = catalogData.satellites.findIndex((s) => s.NORAD_CAT_ID === url.sat);
          if (index >= 0) {
            setSelected(index);
            // 等第一幀解算出位置後再移動鏡頭，否則目標座標還是零。
            window.setTimeout(() => sceneRef.current?.flyToSatellite(index), 800);
          }
        }

        // 還原完畢，此後的狀態變動才可以寫回網址。
        restoredRef.current = true;
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      }
    })();

    return () => {
      cancelled = true;
      propagatorRef.current?.dispose();
      sceneRef.current?.destroy();
      propagatorRef.current = null;
      sceneRef.current = null;
    };
    // 這個 effect 刻意只跑一次；station 的後續變更由另一個 effect 同步。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // --- 低頻的介面取樣 -------------------------------------------------------
  // 傳播以約 15Hz 進行，但人眼讀不了那麼快的數字，取樣到 4Hz 就足夠且省下大量重繪。
  useEffect(() => {
    let lastRateAt = performance.now();
    let lastFrameCount = frameCountRef.current;

    const tick = () => {
      const scene = sceneRef.current;
      if (!scene || frameCountRef.current === 0) return;

      const now = performance.now();
      const elapsed = now - lastRateAt;

      setClockMs(JulianDate.toDate(scene.viewer.clock.currentTime).getTime());

      // 位置向場景查詢，而非直接讀取傳播幀 —— 那些緩衝區早已交還給 Worker。
      const state = selected != null ? scene.getState(selected) : null;
      if (state && selected != null) {
        const rec = catalog?.satellites[selected];
        setTelemetry({
          ...state,
          // 用軌道能量關係推速度，比對位置逐幀差分穩定得多。
          speedKmS: rec ? deriveElements(rec).meanVelocityKmS : 0,
        });

      } else {
        setTelemetry(null);
      }

      setDetail(frameStatsRef.current.detail);
      setObserverSunElevation(frameStatsRef.current.observerSunElevation);

      if (elapsed >= 1000) {
        const produced = frameCountRef.current - lastFrameCount;
        setStats((s) => ({
          ...s,
          computeMs: frameStatsRef.current.computeMs,
          fps: Math.round((produced * 1000) / elapsed),
          visibleFromStation: frameStatsRef.current.visibleFromStation,
          sunlit: frameStatsRef.current.sunlit,
        }));
        lastFrameCount = frameCountRef.current;
        lastRateAt = now;
      }
    };

    const id = window.setInterval(tick, 250);
    return () => window.clearInterval(id);
  }, [selected, catalog]);

  // --- 篩選 -----------------------------------------------------------------
  const filteredIndices = useMemo(() => {
    if (!catalog) return null;
    const {
      search,
      constellations,
      regimes,
      owners,
      objectTypes,
      debrisClouds,
      includeUnclassified,
    } = filters;
    const needle = search.trim().toUpperCase();
    const sats = catalog.satellites;

    const mask = new Uint8Array(sats.length);
    const list: number[] = [];

    for (let i = 0; i < sats.length; i += 1) {
      const rec = sats[i];

      if (constellations.size > 0) {
        if (!rec.constellation || !constellations.has(rec.constellation)) continue;
      } else if (!includeUnclassified && !rec.constellation) {
        continue;
      }

      if (regimes.size > 0 && !regimes.has(rec.regime)) continue;
      if (owners.size > 0 && (!rec.owner || !owners.has(rec.owner))) continue;
      if (objectTypes.size > 0 && !objectTypes.has(rec.objectType)) continue;
      if (debrisClouds.size > 0 && (!rec.debrisCloud || !debrisClouds.has(rec.debrisCloud))) {
        continue;
      }

      if (needle) {
        // NORAD 編號與名稱都能搜，操作人員兩種習慣都常見。
        const nameHit = rec.OBJECT_NAME.toUpperCase().includes(needle);
        const idHit = String(rec.NORAD_CAT_ID).includes(needle);
        const intlHit = rec.OBJECT_ID?.toUpperCase().includes(needle);
        if (!nameHit && !idHit && !intlHit) continue;
      }

      mask[i] = 1;
      // 清單只需要前若干筆即可捲動瀏覽，全部收進陣列反而拖慢篩選。
      if (list.length < 3000) list.push(i);
    }

    let visible = 0;
    for (let i = 0; i < mask.length; i += 1) visible += mask[i];

    return { mask, list, visible };
  }, [catalog, filters]);

  useEffect(() => {
    if (!filteredIndices || !sceneRef.current) return;
    sceneRef.current.setVisibility(filteredIndices.mask);
    setStats((s) => ({ ...s, visible: filteredIndices.visible }));
  }, [filteredIndices]);

  useEffect(() => {
    sceneRef.current?.setColorMode(colorMode);
  }, [colorMode]);

  // --- 選取變更時取得軌道與過境預報 -----------------------------------------
  useEffect(() => {
    const scene = sceneRef.current;
    const propagator = propagatorRef.current;
    if (!scene || !propagator) return;

    scene.setSelected(selected);
    setPasses(null);
    // 都卜勒與徑向速度只對選定目標計算，選取變更時同步告知 Worker。
    propagator.setDetailTarget(selected, frequencyMHz);

    if (selected == null) {
      setDetail(null);
      return;
    }

    let cancelled = false;
    const nowMs = JulianDate.toDate(scene.viewer.clock.currentTime).getTime();

    propagator.requestOrbit(selected, nowMs).then((orbit) => {
      if (!cancelled) scene.setOrbit(orbit);
    });

    setPassesLoading(true);
    propagator.requestPasses(selected, nowMs, 24, station).then((result) => {
      if (cancelled) return;
      setPasses(result);
      setPassesLoading(false);
    });

    return () => {
      cancelled = true;
    };
  }, [selected, station, frequencyMHz]);

  useEffect(() => {
    sceneRef.current?.setGroundStation(station);
    // 視線角是每幀批次計算的一部分，觀測站換了要讓 Worker 知道。
    propagatorRef.current?.setStation(station);
  }, [station]);

  useEffect(() => {
    sceneRef.current?.setShowEclipse(showEclipse);
  }, [showEclipse]);

  useEffect(() => {
    propagatorRef.current?.setConjunctionThreshold(
      proximityEnabled ? proximityThresholdKm : 0,
    );
    if (!proximityEnabled) setConjunctions(null);
  }, [proximityEnabled, proximityThresholdKm]);

  useEffect(() => {
    sceneRef.current?.setStationVisibleOnly(stationVisibleOnly, station.minElevation);
  }, [stationVisibleOnly, station.minElevation]);

  // --- 時間控制 -------------------------------------------------------------
  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene) return;
    scene.viewer.clock.multiplier = multiplier;
    scene.viewer.clock.shouldAnimate = !paused;
  }, [multiplier, paused, catalog]);

  const resetToNow = useCallback(() => {
    const scene = sceneRef.current;
    if (!scene) return;
    scene.viewer.clock.currentTime = JulianDate.now();
    setMultiplier(1);
    setPaused(false);
  }, []);

  const alerts: Alert[] = useMemo(() => {
    if (!catalog) return [];
    return evaluateAlerts(catalog.satellites, Date.now());
  }, [catalog]);

  /** 導航衛星在目錄中的索引，依星座分組。建一次即可重複使用。 */
  const gnssIndices = useMemo(() => {
    if (!catalog) return null;
    const groups = new Map<string, number[]>(GNSS_KEYS.map((k) => [k, []]));
    catalog.satellites.forEach((rec, i) => {
      const bucket = rec.constellation ? groups.get(rec.constellation) : undefined;
      bucket?.push(i);
    });
    return groups;
  }, [catalog]);

  // DOP 只牽涉一百多顆導航衛星，而且幾何在數秒內不會明顯變化，
  // 每兩秒重算一次已足夠，沒必要跟著傳播頻率跑。
  useEffect(() => {
    if (!gnssIndices || !meta) return;

    const recompute = () => {
      const scene = sceneRef.current;
      if (!scene) return;

      const all: DopObservation[] = [];
      const perConstellation: ConstellationDop[] = [];

      for (const key of GNSS_KEYS) {
        const indices = gnssIndices.get(key) ?? [];
        const observations: DopObservation[] = [];

        for (const i of indices) {
          const state = scene.getState(i);
          if (!state || state.elevation < station.minElevation) continue;
          observations.push({ azimuth: state.azimuth, elevation: state.elevation });
        }

        all.push(...observations);
        const info = meta.constellations.find((c) => c.key === key);
        perConstellation.push({
          key,
          label: info?.label ?? key,
          color: info?.color ?? '#8892a6',
          visible: observations.length,
          dop: computeDop(observations),
        });
      }

      setDop({ combined: computeDop(all), perConstellation });
    };

    recompute();
    const id = window.setInterval(recompute, 2000);
    return () => window.clearInterval(id);
  }, [gnssIndices, meta, station.minElevation]);

  const selectedRecord: SatelliteRecord | null =
    selected != null && catalog ? catalog.satellites[selected] : null;

  const handleSelectFromList = useCallback((index: number) => {
    setSelected(index);
    setFollowing(false);
    sceneRef.current?.flyToSatellite(index);
  }, []);

  const toggleFollow = useCallback(() => {
    const scene = sceneRef.current;
    if (!scene) return;
    const next = !scene.isFollowing;
    scene.setFollow(next);
    // 目標尚未解算出位置時鎖定會失敗，以場景的實際狀態為準。
    setFollowing(scene.isFollowing && next);
  }, []);

  // --- 網址狀態同步 ---------------------------------------------------------
  useEffect(() => {
    if (!catalog || !restoredRef.current) return;
    writeUrlState({
      sat: selected != null ? (catalog.satellites[selected]?.NORAD_CAT_ID ?? null) : null,
      station: station.id,
      color: colorMode,
      tab: activeTab,
      constellations: [...filters.constellations],
      regimes: [...filters.regimes],
      owners: [...filters.owners],
      clouds: [...filters.debrisClouds],
    });
  }, [catalog, selected, station, colorMode, activeTab, filters]);

  if (error) {
    return (
      <div className="fatal">
        <h1>軌道資料源無法連線</h1>
        <p>{error}</p>
        <p className="hint">
          請確認後端服務已啟動（<code>npm run dev:server</code>），
          且本機能連線至 celestrak.org。
        </p>
      </div>
    );
  }

  return (
    <div className="app">
      <div className="globe" ref={containerRef} />

      {loadingStage && (
        <div className="boot">
          <div className="boot-inner">
            <div className="boot-ring" />
            <h1>ORBITAL WATCH</h1>
            <p>{loadingStage}</p>
          </div>
        </div>
      )}

      {catalog && meta && (
        <>
          <Header catalog={catalog} stats={stats} />

          <aside className="panel panel-left">
            <CatalogPanel
              catalog={catalog}
              meta={meta}
              filters={filters}
              onFiltersChange={setFilters}
              colorMode={colorMode}
              onColorModeChange={setColorMode}
              indices={filteredIndices?.list ?? []}
              visibleCount={filteredIndices?.visible ?? 0}
              selected={selected}
              onSelect={handleSelectFromList}
            />
          </aside>

          <aside className="panel panel-right">
            <PanelTabs
              active={activeTab}
              onChange={setActiveTab}
              badges={{
                sky: stats.visibleFromStation,
                passes: passes?.filter((p) => p.visual).length,
                gnss: dop.combined ? dop.combined.pdop.toFixed(1) : undefined,
                proximity: conjunctions?.total,
                alerts: alerts.length,
              }}
            >
              {activeTab === 'telemetry' && (
                <TelemetryPanel
                  record={selectedRecord}
                  telemetry={telemetry}
                  meta={meta}
                  onFocus={() => selected != null && sceneRef.current?.flyToSatellite(selected)}
                  onClear={() => setSelected(null)}
                  following={following}
                  onToggleFollow={toggleFollow}
                />
              )}
              {activeTab === 'sky' && (
                <SkyPanel
                  station={station}
                  stats={stats}
                  telemetry={telemetry}
                  detail={detail}
                  observerSunElevation={observerSunElevation}
                  frequencyMHz={frequencyMHz}
                  onFrequencyChange={setFrequencyMHz}
                  satelliteName={selectedRecord?.OBJECT_NAME ?? null}
                  showEclipse={showEclipse}
                  stationVisibleOnly={stationVisibleOnly}
                  onToggleEclipse={setShowEclipse}
                  onToggleStationOnly={setStationVisibleOnly}
                />
              )}
              {activeTab === 'passes' && (
                <StationPanel
                  station={station}
                  onStationChange={setStation}
                  passes={passes}
                  loading={passesLoading}
                  hasSelection={selectedRecord != null}
                  satelliteName={selectedRecord?.OBJECT_NAME ?? null}
                  onFocusStation={() => sceneRef.current?.flyToStation(station)}
                />
              )}
              {activeTab === 'gnss' && (
                <DopPanel
                  station={station}
                  combined={dop.combined}
                  perConstellation={dop.perConstellation}
                />
              )}
              {activeTab === 'proximity' && (
                <ProximityPanel
                  report={conjunctions}
                  catalog={catalog}
                  thresholdKm={proximityThresholdKm}
                  enabled={proximityEnabled}
                  onThresholdChange={setProximityThresholdKm}
                  onToggle={setProximityEnabled}
                  onSelect={handleSelectFromList}
                />
              )}
              {activeTab === 'alerts' && (
                <AlertsPanel alerts={alerts} catalog={catalog} onSelect={handleSelectFromList} />
              )}
            </PanelTabs>
          </aside>

          <TimeBar
            clockMs={clockMs}
            multiplier={multiplier}
            paused={paused}
            stats={stats}
            onMultiplierChange={setMultiplier}
            onTogglePause={() => setPaused((p) => !p)}
            onReset={resetToNow}
            onHome={() => sceneRef.current?.setHomeView()}
          />
        </>
      )}
    </div>
  );
}
