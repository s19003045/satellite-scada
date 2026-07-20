// 這一行必須排在所有其他 import 之前：它設定 Cesium 的資產基底路徑，
// 而 ES 模組的 import 副作用是依序執行的。
import './cesiumBase';

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import 'cesium/Build/Cesium/Widgets/widgets.css';
import './styles.css';
import App from './App';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
