#!/usr/bin/env node
/**
 * 以無頭瀏覽器實際載入平台，收集主控台輸出、頁面錯誤與自訂的驗收訊號。
 *
 * 這個平台的關鍵風險都只在真實瀏覽器裡才會浮現 —— WASM 能否在 Worker 中初始化、
 * Cesium 能否取得 WebGL 內容、全量目錄算繪是否掉幀 —— 光靠打包成功無法證明。
 */
import puppeteer from 'puppeteer-core';

const URL = process.env.CHECK_URL || 'http://127.0.0.1:5173/';
const TIMEOUT_MS = Number(process.env.CHECK_TIMEOUT || 180_000);
const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome';

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  args: [
    '--no-sandbox',
    '--disable-dev-shm-usage',
    // 無頭環境沒有實體 GPU，強制走 SwiftShader 軟體算繪，Cesium 才拿得到 WebGL。
    '--enable-unsafe-swiftshader',
    '--use-gl=angle',
    '--use-angle=swiftshader',
    '--window-size=1600,900',
  ],
});

const page = await browser.newPage();
await page.setViewport({ width: 1600, height: 900 });

const logs = [];
page.on('console', (msg) => {
  const text = msg.text();
  logs.push(`[${msg.type()}] ${text}`);
  console.log(`[console.${msg.type()}] ${text}`);
});
page.on('pageerror', (err) => {
  logs.push(`[pageerror] ${err.message}`);
  console.log(`[pageerror] ${err.message}`);
});
page.on('requestfailed', (req) => {
  const failure = req.failure()?.errorText || 'unknown';
  // 取消的請求是正常的瀏覽行為，不值得汙染輸出。
  if (failure.includes('ERR_ABORTED')) return;
  console.log(`[requestfailed] ${req.url()} — ${failure}`);
});

console.log(`→ 載入 ${URL}`);
await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 60_000 });

// 應用程式完成自我檢測後會掛上 window.__SCADA_READY__。
try {
  await page.waitForFunction('window.__SCADA_READY__ === true', { timeout: TIMEOUT_MS, polling: 500 });
  console.log('✓ 平台回報就緒');
} catch {
  console.log('✗ 等待就緒訊號逾時');
}

const report = await page.evaluate(() => window.__SCADA_REPORT__ ?? null);
if (report) {
  console.log('\n=== 平台自我檢測報告 ===');
  console.log(JSON.stringify(report, null, 2));
}

const shot = process.env.SCREENSHOT;
if (shot) {
  await page.screenshot({ path: shot });
  console.log(`\n→ 已截圖至 ${shot}`);
}

await browser.close();

const failed = logs.some((l) => l.startsWith('[pageerror]') || l.startsWith('[error]'));
process.exit(failed || !report ? 1 : 0);
