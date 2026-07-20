/**
 * Cesium 在執行期才動態載入自己的 Worker、貼圖與解碼器，需要先知道它們的位置。
 *
 * ES 模組的 import 會被提升到模組本體之前執行，所以這個設定不能寫在 main.tsx 的
 * import 之後 —— 必須獨立成一個先被匯入的模組，才保證早於 Cesium 本體初始化。
 */
declare global {
  interface Window {
    CESIUM_BASE_URL: string;
    /** 無頭驗收腳本用來判斷平台是否完成自我檢測。 */
    __SCADA_READY__?: boolean;
    __SCADA_REPORT__?: Record<string, unknown>;
    __SCADA_DEBUG__?: () => Record<string, unknown>;
  }
}

window.CESIUM_BASE_URL = '/cesium';

export {};
