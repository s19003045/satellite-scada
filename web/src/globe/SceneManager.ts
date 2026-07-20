import {
  Viewer,
  ImageryLayer,
  TileMapServiceImageryProvider,
  buildModuleUrl,
  Cartesian3,
  Cartesian2,
  Color,
  PointPrimitiveCollection,
  PolylineCollection,
  Material,
  Matrix4,
  Matrix3,
  JulianDate,
  ScreenSpaceEventType,
  ScreenSpaceEventHandler,
  LabelCollection,
  LabelStyle,
  VerticalOrigin,
  HorizontalOrigin,
  NearFarScalar,
  CallbackProperty,
  Cartographic,
  Math as CesiumMath,
  Ellipsoid,
  SceneMode,
  Entity,
  ConstantProperty,
  BlendOption,
  Transforms,
  HeadingPitchRange,
} from 'cesium';
import { gstime } from 'satellite.js';

import type { SatelliteRecord, GroundStation } from '../types';
import type { Frame, OrbitResult } from '../lib/propagatorClient';
import { footprintRadiusKm } from '../lib/orbital';

export type ColorMode = 'constellation' | 'regime' | 'altitude' | 'debris';

export interface SceneCallbacks {
  onPick: (index: number | null) => void;
}

/** 高度著色的漸層錨點（公里 → 顏色）。低軌偏青、同步軌道偏橙。 */
const ALTITUDE_STOPS: Array<[number, Color]> = [
  [200, Color.fromCssColorString('#00e5ff')],
  [800, Color.fromCssColorString('#3dff9e')],
  [2000, Color.fromCssColorString('#ffe066')],
  [20000, Color.fromCssColorString('#ff9f43')],
  [40000, Color.fromCssColorString('#ff5c7a')],
];

/** 未歸屬任何已知星座的物件用色。刻意壓低亮度當作背景星群。 */
const UNCLASSIFIED_COLOR = Color.fromCssColorString('#5b6478');

/** 碎片雲著色模式下，非碎片物件的背景色。 */
const DIMMED_BACKGROUND = Color.fromCssColorString('#2c3547');

/** 地影中的衛星保留的最低亮度。全暗會讓夜側整片消失，反而看不出地影的形狀。 */
const ECLIPSE_MIN_ALPHA = 0.22;

/**
 * 地影亮度的量化階數。
 *
 * 地影比例每幀都有微幅變動，若直接換算成透明度，16,000 個點的顏色就會
 * 幀幀都不同，Cesium 必須每幀重寫整份顏色頂點緩衝區 —— 實測會讓更新率
 * 從 15Hz 掉到 7Hz。量化成有限階數後，絕大多數衛星的顏色在相鄰幀之間
 * 完全相同，顏色寫入因此幾乎全部省下，視覺上也看不出差別。
 */
const ECLIPSE_LEVELS = 24;

const dimScratch = new Color();

function shadowLevel(shadowFraction: number): number {
  if (!(shadowFraction > 0)) return 0;
  return Math.round(Math.min(1, shadowFraction) * ECLIPSE_LEVELS);
}

/** 依量化後的地影階數調整亮度。0 階為完全受照，最高階為本影。 */
function dimForLevel(base: Color, level: number): Color {
  if (level === 0) return base;
  const alpha = 1 - (1 - ECLIPSE_MIN_ALPHA) * (level / ECLIPSE_LEVELS);
  return Color.fromAlpha(base, alpha, dimScratch);
}

function altitudeColor(altKm: number): Color {
  if (altKm <= ALTITUDE_STOPS[0][0]) return ALTITUDE_STOPS[0][1];
  for (let i = 1; i < ALTITUDE_STOPS.length; i += 1) {
    const [hiAlt, hiColor] = ALTITUDE_STOPS[i];
    const [loAlt, loColor] = ALTITUDE_STOPS[i - 1];
    if (altKm <= hiAlt) {
      // 高度跨越數個數量級，用對數內插才不會讓低軌全部擠成同一色。
      const t =
        (Math.log(altKm) - Math.log(loAlt)) / (Math.log(hiAlt) - Math.log(loAlt));
      return Color.lerp(loColor, hiColor, Math.min(1, Math.max(0, t)), new Color());
    }
  }
  return ALTITUDE_STOPS[ALTITUDE_STOPS.length - 1][1];
}

/**
 * 封裝所有 Cesium 的指令式操作。
 *
 * React 完全不參與每幀更新 —— 位置資料直接寫進圖元集合，
 * 讓 16,000 顆衛星的更新維持在繪圖執行緒的預算內。
 */
export class SceneManager {
  viewer: Viewer;
  private points: PointPrimitiveCollection;
  private labels: LabelCollection;
  private orbitLines: PolylineCollection;
  private trackLines: PolylineCollection;

  private records: SatelliteRecord[] = [];
  private constellationColors = new Map<string, Color>();
  private regimeColors = new Map<string, Color>();
  private cloudColors = new Map<string, Color>();
  private colorMode: ColorMode = 'constellation';

  /** 目前可見的衛星索引遮罩，由篩選條件決定。 */
  private visibility: Uint8Array = new Uint8Array(0);
  private selectedIndex: number | null = null;
  private hoveredIndex: number | null = null;
  /** 鏡頭是否鎖定跟隨選定衛星。 */
  private following = false;

  /**
   * 傳播結果的常駐副本。
   *
   * Worker 回傳的 TypedArray 會在下一次請求時被轉移回去重複使用，屆時緩衝區隨即失效；
   * 任何在該幀的同步處理之後才讀取的程式碼都會拿到 undefined。
   * 因此凡是要「稍後再查」的資料，一律複製到這裡由主執行緒自行持有。
   */
  private positionsCopy: Float32Array = new Float32Array(0);
  private geodeticCopy: Float32Array = new Float32Array(0);
  private validCopy: Uint8Array = new Uint8Array(0);
  private shadowCopy: Float32Array = new Float32Array(0);
  private lookAnglesCopy: Float32Array = new Float32Array(0);
  private frameCount = 0;

  /** 每個點目前套用的地影階數，用來判斷顏色是否真的需要重寫。 */
  private appliedShadowLevel: Uint8Array = new Uint8Array(0);

  /** 是否把進入地影的衛星畫暗。地影資料每幀都有，這只是要不要呈現的選擇。 */
  private showEclipse = true;
  /** 只顯示此刻在觀測站上空的衛星。 */
  private stationVisibleOnly = false;
  private stationMinElevation = 10;
  private orbit: OrbitResult | null = null;

  private stationEntity: Entity | null = null;
  private stationCircle: Entity | null = null;
  private footprintEntity: Entity | null = null;

  private scratch = new Cartesian3();
  private handler: ScreenSpaceEventHandler;

  constructor(container: HTMLElement, callbacks: SceneCallbacks) {
    this.viewer = new Viewer(container, {
      // 用 Cesium 內建的 Natural Earth II 貼圖，整個平台不依賴任何外部圖磚服務或存取權杖。
      baseLayer: ImageryLayer.fromProviderAsync(
        TileMapServiceImageryProvider.fromUrl(
          buildModuleUrl('Assets/Textures/NaturalEarthII'),
        ),
        {},
      ),
      baseLayerPicker: false,
      geocoder: false,
      homeButton: false,
      sceneModePicker: false,
      navigationHelpButton: false,
      animation: false,
      timeline: false,
      fullscreenButton: false,
      infoBox: false,
      selectionIndicator: false,
      shouldAnimate: true,
      sceneMode: SceneMode.SCENE3D,
      contextOptions: { webgl: { powerPreference: 'high-performance' } },
    });

    const scene = this.viewer.scene;
    // 由時鐘推算太陽方位，晨昏線因此是真實的而非裝飾。
    scene.globe.enableLighting = true;
    scene.globe.showGroundAtmosphere = true;
    scene.highDynamicRange = false;
    scene.fog.enabled = false;
    scene.globe.baseColor = Color.BLACK;
    // 衛星在夜側同樣要看得清楚，太重的大氣散射會把它們吃掉。
    if (scene.skyAtmosphere) scene.skyAtmosphere.brightnessShift = -0.1;
    this.viewer.cesiumWidget.creditContainer.setAttribute('style', 'display:none');

    this.points = scene.primitives.add(new PointPrimitiveCollection());
    // 地影中的衛星以透明度表現亮度衰減，因此必須保留半透明混色路徑。
    this.points.blendOption = BlendOption.OPAQUE_AND_TRANSLUCENT;

    this.orbitLines = scene.primitives.add(new PolylineCollection());
    this.trackLines = scene.primitives.add(new PolylineCollection());
    this.labels = scene.primitives.add(new LabelCollection());

    this.handler = new ScreenSpaceEventHandler(scene.canvas);
    this.handler.setInputAction((movement: { position: Cartesian2 }) => {
      const picked = scene.pick(movement.position);
      const id = picked?.id;
      callbacks.onPick(typeof id === 'number' ? id : null);
    }, ScreenSpaceEventType.LEFT_CLICK);

    this.handler.setInputAction((movement: { endPosition: Cartesian2 }) => {
      const picked = scene.pick(movement.endPosition);
      const id = picked?.id;
      this.setHovered(typeof id === 'number' ? id : null);
    }, ScreenSpaceEventType.MOUSE_MOVE);

    this.setHomeView();
  }

  /** 拉遠到能一眼看見整個星群的距離 —— 平台開場就該是太空視角。 */
  setHomeView() {
    // 跟隨中的相機被綁在衛星的參考框架裡，必須先鬆綁才能自由移動。
    if (this.following) this.setFollow(false);
    this.viewer.camera.setView({
      destination: Cartesian3.fromDegrees(0, 15, 42_000_000),
    });
  }

  setCatalog(
    records: SatelliteRecord[],
    constellationColors: Record<string, string>,
    regimeColors: Record<string, string>,
    cloudColors: Record<string, string> = {},
  ) {
    this.records = records;
    this.constellationColors = new Map(
      Object.entries(constellationColors).map(([k, v]) => [k, Color.fromCssColorString(v)]),
    );
    this.regimeColors = new Map(
      Object.entries(regimeColors).map(([k, v]) => [k, Color.fromCssColorString(v)]),
    );
    this.cloudColors = new Map(
      Object.entries(cloudColors).map(([k, v]) => [k, Color.fromCssColorString(v)]),
    );

    this.points.removeAll();
    this.visibility = new Uint8Array(records.length).fill(1);
    this.appliedShadowLevel = new Uint8Array(records.length);

    for (let i = 0; i < records.length; i += 1) {
      this.points.add({
        position: Cartesian3.ZERO,
        color: this.colorFor(i, 0),
        pixelSize: 2.4,
        // 靠近時放大、遠離時縮小，遠看是星群、近看是個體。
        scaleByDistance: new NearFarScalar(1.5e6, 2.2, 4.0e7, 0.75),
        id: i,
      });
    }
  }

  private colorFor(index: number, altKm: number): Color {
    const rec = this.records[index];
    if (!rec) return Color.WHITE;

    if (this.colorMode === 'altitude') return altitudeColor(altKm || 500);

    if (this.colorMode === 'regime') {
      return this.regimeColors.get(rec.regime) ?? UNCLASSIFIED_COLOR;
    }

    if (this.colorMode === 'debris') {
      // 非碎片一律壓暗，讓各個碎片雲的分布形狀從背景中浮出來。
      if (!rec.debrisCloud) return DIMMED_BACKGROUND;
      return this.cloudColors.get(rec.debrisCloud) ?? UNCLASSIFIED_COLOR;
    }

    if (rec.constellation) {
      return this.constellationColors.get(rec.constellation) ?? UNCLASSIFIED_COLOR;
    }
    // 未歸屬任何星座的物件刻意壓暗，讓有意義的星座浮出來。
    return UNCLASSIFIED_COLOR;
  }

  setColorMode(mode: ColorMode) {
    this.colorMode = mode;
    this.refreshColors();
  }

  private refreshColors() {
    const geo = this.geodeticCopy;
    const hasData = geo.length > 0;
    for (let i = 0; i < this.points.length; i += 1) {
      const alt = hasData ? geo[i * 3 + 2] : 0;
      this.points.get(i).color = this.colorFor(i, alt);
    }
    // 填入不可能出現的階數，強迫下一幀重新套用地影亮度。
    this.appliedShadowLevel.fill(255);
    this.applySelectionStyling();
  }

  /**
   * 查詢某顆衛星最近一次的解算狀態。
   * 供介面在傳播幀之外的時間點取值 —— 資料來自主執行緒自有的副本，不會失效。
   */
  getState(index: number): {
    latitude: number;
    longitude: number;
    altitudeKm: number;
    shadowFraction: number;
    azimuth: number;
    elevation: number;
    rangeKm: number;
  } | null {
    if (index < 0 || index >= this.frameCount || this.validCopy[index] !== 1) return null;
    const o = index * 3;
    return {
      latitude: this.geodeticCopy[o],
      longitude: this.geodeticCopy[o + 1],
      altitudeKm: this.geodeticCopy[o + 2],
      shadowFraction: this.shadowCopy[index],
      azimuth: this.lookAnglesCopy[o],
      elevation: this.lookAnglesCopy[o + 1],
      rangeKm: this.lookAnglesCopy[o + 2],
    };
  }

  /** 切換地影暗化呈現。 */
  setShowEclipse(show: boolean) {
    this.showEclipse = show;
    this.refreshColors();
  }

  /** 只顯示此刻位於觀測站上空的衛星。 */
  setStationVisibleOnly(only: boolean, minElevation: number) {
    this.stationVisibleOnly = only;
    this.stationMinElevation = minElevation;
  }

  /** 套用篩選結果。傳入的遮罩長度需與目錄一致。 */
  setVisibility(mask: Uint8Array) {
    this.visibility = mask;
    for (let i = 0; i < this.points.length; i += 1) {
      this.points.get(i).show = mask[i] === 1;
    }
  }

  private setHovered(index: number | null) {
    if (this.hoveredIndex === index) return;
    this.hoveredIndex = index;
    this.viewer.scene.canvas.style.cursor = index != null ? 'pointer' : 'default';
  }

  setSelected(index: number | null) {
    const prev = this.selectedIndex;
    this.selectedIndex = index;

    // 目標換了就解除跟隨，否則相機會突然跳到另一顆衛星旁邊。
    if (this.following && prev !== index) this.setFollow(false);

    if (prev != null && prev < this.points.length) {
      const p = this.points.get(prev);
      p.pixelSize = 2.4;
      p.color = this.colorFor(prev, this.geodeticCopy[prev * 3 + 2] ?? 0);
    }

    this.labels.removeAll();
    this.orbitLines.removeAll();
    this.trackLines.removeAll();
    this.orbit = null;
    this.clearFootprint();

    if (index == null) return;
    this.applySelectionStyling();

    const rec = this.records[index];
    if (rec) {
      this.labels.add({
        text: rec.OBJECT_NAME,
        font: '500 13px "IBM Plex Mono", ui-monospace, monospace',
        fillColor: Color.WHITE,
        outlineColor: Color.fromCssColorString('#000000'),
        outlineWidth: 3,
        style: LabelStyle.FILL_AND_OUTLINE,
        verticalOrigin: VerticalOrigin.BOTTOM,
        horizontalOrigin: HorizontalOrigin.LEFT,
        pixelOffset: new Cartesian2(10, -6),
        position: Cartesian3.ZERO,
      });
    }
  }

  private applySelectionStyling() {
    if (this.selectedIndex == null || this.selectedIndex >= this.points.length) return;
    const p = this.points.get(this.selectedIndex);
    p.pixelSize = 11;
    p.color = Color.fromCssColorString('#ffffff');
    p.show = true; // 選取的目標即使被篩選排除也必須看得到
  }

  /**
   * 設定選定衛星的軌道環與地面軌跡。
   * 軌道環以慣性座標傳入，之後每幀只需更新旋轉矩陣。
   */
  setOrbit(result: OrbitResult) {
    this.orbit = result;
    this.orbitLines.removeAll();
    this.trackLines.removeAll();

    const ringPositions: Cartesian3[] = [];
    for (let i = 0; i < result.ring.length; i += 3) {
      const x = result.ring[i];
      if (!Number.isFinite(x) || (x === 0 && result.ring[i + 1] === 0)) continue;
      ringPositions.push(new Cartesian3(x, result.ring[i + 1], result.ring[i + 2]));
    }
    if (ringPositions.length > 1) {
      // 首尾相接讓軌道閉合成環。
      ringPositions.push(ringPositions[0].clone());
      this.orbitLines.add({
        positions: ringPositions,
        width: 1.6,
        material: Material.fromType('Color', {
          color: Color.fromCssColorString('#00e5ff').withAlpha(0.55),
        }),
      });
    }

    // 地面軌跡以 NaN 分段，避免跨換日線時拉出橫貫地球的假線段。
    let segment: Cartesian3[] = [];
    const flush = () => {
      if (segment.length > 1) {
        this.trackLines.add({
          positions: segment,
          width: 1.4,
          material: Material.fromType('Color', {
            color: Color.fromCssColorString('#ffd166').withAlpha(0.75),
          }),
        });
      }
      segment = [];
    };

    for (let i = 0; i < result.track.length; i += 2) {
      const lon = result.track[i];
      const lat = result.track[i + 1];
      if (!Number.isFinite(lon) || !Number.isFinite(lat)) {
        flush();
        continue;
      }
      // 略抬離地表，避免與地形共面造成閃爍。
      segment.push(Cartesian3.fromDegrees(lon, lat, 12_000));
    }
    flush();

    this.updateOrbitRotation();
  }

  /**
   * 以當下的格林威治恆星時旋轉軌道環，把慣性座標對齊到地球固連框架。
   * 這是 TEME→ECF 的完整轉換（繞 Z 軸旋轉），成本僅一個矩陣。
   */
  private updateOrbitRotation() {
    if (!this.orbit) return;
    const timeMs = JulianDate.toDate(this.viewer.clock.currentTime).getTime();
    const theta = gstime(new Date(timeMs));
    const rot = Matrix3.fromRotationZ(-theta, new Matrix3());
    // 旋轉方向與 eciToEcf 一致：固連座標 = Rz(-θ) · 慣性座標。
    this.orbitLines.modelMatrix = Matrix4.fromRotationTranslation(
      rot,
      Cartesian3.ZERO,
      new Matrix4(),
    );
  }

  /** 每收到一幀傳播結果就更新所有點位。這是整個算繪路徑的熱點。 */
  applyFrame(frame: Frame) {
    const { positions, valid, geodetic } = frame;

    // 先留下副本再動用資料：這一幀的緩衝區在本函式回傳後就會被交還給 Worker。
    if (this.positionsCopy.length !== positions.length) {
      this.positionsCopy = new Float32Array(positions.length);
      this.geodeticCopy = new Float32Array(geodetic.length);
      this.validCopy = new Uint8Array(valid.length);
      this.shadowCopy = new Float32Array(frame.shadow.length);
      this.lookAnglesCopy = new Float32Array(frame.lookAngles.length);
    }
    this.positionsCopy.set(positions);
    this.geodeticCopy.set(geodetic);
    this.validCopy.set(valid);
    this.shadowCopy.set(frame.shadow);
    this.lookAnglesCopy.set(frame.lookAngles);
    this.frameCount = frame.count;

    const n = Math.min(frame.count, this.points.length);
    const byAltitude = this.colorMode === 'altitude';
    const { shadow, lookAngles } = frame;

    for (let i = 0; i < n; i += 1) {
      const p = this.points.get(i);
      if (valid[i] === 0) {
        p.show = false;
        continue;
      }
      const o = i * 3;
      this.scratch.x = positions[o];
      this.scratch.y = positions[o + 1];
      this.scratch.z = positions[o + 2];
      p.position = this.scratch;

      let visible = this.visibility[i] === 1;
      if (visible && this.stationVisibleOnly) {
        visible = lookAngles[o + 1] >= this.stationMinElevation;
      }
      p.show = visible;
      if (!visible) continue;

      // 顏色只在實際會變的情況下重寫。高度著色本來就逐幀變動；地影著色則
      // 靠量化階數判斷，階數沒變就跳過，省下整份顏色緩衝區的重建。
      const level = this.showEclipse ? shadowLevel(shadow[i]) : 0;
      if (byAltitude || level !== this.appliedShadowLevel[i]) {
        // 進入地影的衛星以透明度呈現：受照者全亮，本影者僅餘微光。
        // 這不只是視覺效果 —— 地影中的衛星肉眼看不見，是可見過境的判定依據。
        const base = byAltitude ? altitudeColor(geodetic[o + 2]) : this.colorFor(i, 0);
        p.color = dimForLevel(base, level);
        this.appliedShadowLevel[i] = level;
      }
    }

    if (this.selectedIndex != null && this.selectedIndex < n) {
      const o = this.selectedIndex * 3;
      if (this.labels.length > 0) {
        this.labels.get(0).position = new Cartesian3(
          positions[o],
          positions[o + 1],
          positions[o + 2],
        );
      }
      this.applySelectionStyling();
      this.updateFootprint(geodetic[o], geodetic[o + 1], geodetic[o + 2]);
    }

    this.updateOrbitRotation();
    this.updateFollow();
  }

  /** 星下點覆蓋圈：衛星此刻能看到的地表範圍。 */
  private updateFootprint(latDeg: number, lonDeg: number, altKm: number) {
    const radius = footprintRadiusKm(altKm) * 1000;
    if (!(radius > 0)) {
      this.clearFootprint();
      return;
    }

    if (!this.footprintEntity) {
      // 用 CallbackProperty 讓單一實體逐幀取值，比反覆重建實體便宜得多。
      this.footprintEntity = this.viewer.entities.add({
        position: new CallbackProperty(() => this.footprintCenter, false) as never,
        ellipse: {
          semiMajorAxis: new CallbackProperty(() => this.footprintRadius, false) as never,
          semiMinorAxis: new CallbackProperty(() => this.footprintRadius, false) as never,
          material: Color.fromCssColorString('#00e5ff').withAlpha(0.09),
          outline: true,
          outlineColor: Color.fromCssColorString('#00e5ff').withAlpha(0.45),
          outlineWidth: 1,
          height: 0,
        },
      });
    }

    this.footprintCenter = Cartesian3.fromDegrees(lonDeg, latDeg, 0);
    this.footprintRadius = radius;
  }

  private footprintCenter = Cartesian3.ZERO;
  private footprintRadius = 0;

  private clearFootprint() {
    if (this.footprintEntity) {
      this.viewer.entities.remove(this.footprintEntity);
      this.footprintEntity = null;
    }
    this.footprintRadius = 0;
  }

  setGroundStation(station: GroundStation | null) {
    if (this.stationEntity) {
      this.viewer.entities.remove(this.stationEntity);
      this.stationEntity = null;
    }
    if (this.stationCircle) {
      this.viewer.entities.remove(this.stationCircle);
      this.stationCircle = null;
    }
    if (!station) return;

    const position = Cartesian3.fromDegrees(station.longitude, station.latitude, station.height);

    this.stationEntity = this.viewer.entities.add({
      position,
      point: {
        pixelSize: 10,
        color: Color.fromCssColorString('#ff4d6d'),
        outlineColor: Color.WHITE,
        outlineWidth: 2,
      },
      label: {
        text: station.name,
        font: '600 12px "IBM Plex Mono", ui-monospace, monospace',
        fillColor: Color.fromCssColorString('#ffd6de'),
        outlineColor: Color.BLACK,
        outlineWidth: 3,
        style: LabelStyle.FILL_AND_OUTLINE,
        verticalOrigin: VerticalOrigin.TOP,
        pixelOffset: new Cartesian2(0, 12),
      },
    });

    // 以最低仰角推得的地面可視半徑：站在這裡最遠能追到多遠的低軌衛星。
    const horizonKm = this.stationHorizonKm(station.minElevation);
    this.stationCircle = this.viewer.entities.add({
      position,
      ellipse: {
        semiMajorAxis: new ConstantProperty(horizonKm * 1000),
        semiMinorAxis: new ConstantProperty(horizonKm * 1000),
        material: Color.fromCssColorString('#ff4d6d').withAlpha(0.07),
        outline: true,
        outlineColor: Color.fromCssColorString('#ff4d6d').withAlpha(0.4),
        height: 0,
      },
    });
  }

  /**
   * 以典型低軌高度估算地面站的可視半徑。
   * 這是給操作人員的視覺參考，真正的可見與否仍由過境預報逐秒計算。
   */
  private stationHorizonKm(minElevationDeg: number, referenceAltKm = 550): number {
    const Re = 6378.137;
    const el = CesiumMath.toRadians(minElevationDeg);
    // 由地心角關係 λ = acos(Re·cos(el) / (Re+h)) − el 得到地表弧長。
    const lambda = Math.acos((Re * Math.cos(el)) / (Re + referenceAltKm)) - el;
    return Re * lambda;
  }

  /**
   * 鎖定鏡頭跟隨選定衛星。
   *
   * 每幀把相機的參考框架設為衛星所在的東-北-天座標系，相機在該框架內的
   * 相對位置維持不變 —— 於是畫面跟著衛星走，而使用者的拖曳與縮放
   * 仍然是繞著目標轉，而不是被逐幀重置。
   */
  setFollow(enabled: boolean) {
    this.following = enabled;

    if (!enabled) {
      // 解除鎖定：把相機交還給世界座標，否則後續操作都會相對於已消失的框架。
      this.viewer.camera.lookAtTransform(Matrix4.IDENTITY);
      return;
    }

    const target = this.currentPosition(this.selectedIndex);
    if (!target) {
      this.following = false;
      return;
    }

    // 初次鎖定時給一個能同時看到衛星與地球輪廓的視角。
    const altitude = Cartographic.fromCartesian(target, Ellipsoid.WGS84)?.height ?? 700_000;
    const range = Math.min(Math.max(altitude * 1.5, 1_200_000), 20_000_000);
    this.viewer.camera.lookAt(
      target,
      new HeadingPitchRange(0, CesiumMath.toRadians(-25), range),
    );
  }

  get isFollowing() {
    return this.following;
  }

  private currentPosition(index: number | null): Cartesian3 | null {
    if (index == null || index < 0 || index >= this.frameCount) return null;
    if (this.validCopy[index] !== 1) return null;
    const o = index * 3;
    return new Cartesian3(
      this.positionsCopy[o],
      this.positionsCopy[o + 1],
      this.positionsCopy[o + 2],
    );
  }

  /** 逐幀更新跟隨框架。相機在框架內的相對位置不動，因此跟隨是平順的。 */
  private updateFollow() {
    if (!this.following) return;
    const target = this.currentPosition(this.selectedIndex);
    if (!target) return;
    this.viewer.camera.lookAtTransform(
      Transforms.eastNorthUpToFixedFrame(target, Ellipsoid.WGS84, new Matrix4()),
    );
  }

  /** 把鏡頭帶到指定衛星，保留一段能看見軌道環的距離。 */
  flyToSatellite(index: number) {
    if (this.following) this.setFollow(false);
    if (index < 0 || index >= this.frameCount) return;
    const o = index * 3;
    const target = new Cartesian3(
      this.positionsCopy[o],
      this.positionsCopy[o + 1],
      this.positionsCopy[o + 2],
    );
    const carto = Cartographic.fromCartesian(target, Ellipsoid.WGS84);
    if (!carto) return;

    // 取景距離要退得夠遠，才同時看得到目標、軌道環與地球輪廓；
    // 貼得太近不但失去脈絡，也會放大內建低解析度底圖的顆粒感。
    const standoff = Math.min(Math.max(carto.height * 2 + 9_000_000, 9_000_000), 60_000_000);

    this.viewer.camera.flyTo({
      destination: Cartesian3.fromRadians(carto.longitude, carto.latitude, standoff),
      duration: 1.6,
    });
  }

  flyToStation(station: GroundStation) {
    this.viewer.camera.flyTo({
      destination: Cartesian3.fromDegrees(station.longitude, station.latitude, 8_000_000),
      duration: 1.4,
    });
  }

  destroy() {
    this.handler.destroy();
    this.viewer.destroy();
  }
}
