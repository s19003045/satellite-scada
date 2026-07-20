# syntax=docker/dockerfile:1

# ============================================================================
# 建置階段：安裝完整相依並打包前端
#
# 需要 web 的所有 devDependencies（vite、tsc、cesium 資產複製外掛）才能
# 產生 web/dist。這些工具不會進入最終映像。
# ============================================================================
FROM node:22-slim AS builder
WORKDIR /app

# 先只複製相依宣告。原始碼變動時，只要相依未變，這一層就能命中快取，
# 省下每次重建都重裝 node_modules 的時間。
COPY package.json package-lock.json ./
COPY server/package.json ./server/package.json
COPY web/package.json ./web/package.json
RUN npm ci

# 複製原始碼並建置前端：tsc 型別檢查 + vite 打包 + cesium 資產複製 → web/dist
COPY server ./server
COPY web ./web
RUN npm run build


# ============================================================================
# 執行階段：僅含伺服器程式碼、其正式相依與前端建置產物
#
# 前端已預先打包成靜態檔，因此執行期完全不需要 cesium/react/vite ——
# 只裝伺服器那五個正式相依，讓映像維持精簡。
# ============================================================================
FROM node:22-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app

# 只安裝伺服器工作區的正式相依。--omit=dev 排除開發相依，
# --workspace 讓 npm 只處理伺服器，不去裝前端那一大包已無用處的相依。
COPY package.json package-lock.json ./
COPY server/package.json ./server/package.json
COPY web/package.json ./web/package.json
RUN npm ci --omit=dev --workspace @satscada/server \
    && npm cache clean --force

# 伺服器程式碼與前端建置產物。伺服器以 web/dist 是否存在來決定要不要
# 兼任靜態檔伺服器（見 server/src/index.js），因此這兩者缺一不可。
COPY server/src ./server/src
COPY --from=builder /app/web/dist ./web/dist

# TLE 快取目錄。實際內容由具名 volume 掛載持久化，這裡先建好並交給
# 非特權使用者，volume 首次建立時才會沿用正確的擁有權。
RUN mkdir -p /app/data/cache && chown -R node:node /app

ENV PORT=8787 \
    HOST=0.0.0.0 \
    CACHE_DIR=/app/data/cache \
    LOG_LEVEL=info

USER node
EXPOSE 8787

CMD ["node", "server/src/index.js"]
