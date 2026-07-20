import type { GroundStation } from '../types';

/**
 * 預設地面站清單。涵蓋各大洲與不同緯度，方便直接比較過境機會的差異 ——
 * 高緯度站看得到極軌衛星的次數明顯多於赤道站。
 */
export const DEFAULT_STATIONS: GroundStation[] = [
  {
    id: 'taipei',
    name: '臺北',
    latitude: 25.033,
    longitude: 121.5654,
    height: 10,
    minElevation: 10,
  },
  {
    id: 'hsinchu',
    name: '新竹 (國家太空中心)',
    latitude: 24.7847,
    longitude: 121.0026,
    height: 30,
    minElevation: 10,
  },
  {
    id: 'svalbard',
    name: 'Svalbard 極地站',
    latitude: 78.2297,
    longitude: 15.3975,
    height: 460,
    minElevation: 5,
  },
  {
    id: 'goldstone',
    name: 'Goldstone 深空站',
    latitude: 35.4267,
    longitude: -116.89,
    height: 1036,
    minElevation: 10,
  },
  {
    id: 'kourou',
    name: 'Kourou 發射場',
    latitude: 5.2394,
    longitude: -52.7683,
    height: 10,
    minElevation: 10,
  },
  {
    id: 'canberra',
    name: 'Canberra 深空站',
    latitude: -35.4014,
    longitude: 148.9817,
    height: 688,
    minElevation: 10,
  },
];
