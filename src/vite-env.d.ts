/// <reference types="vite/client" />

interface ImportMetaEnv {
  /**
   * 高德「Web 服务」类型的 key，只用于机位逆地理取名。
   * 不配也能跑，站名退回默认。注意 VITE_ 变量会被内联进产物，
   * 上线前请在高德控制台配域名白名单。
   */
  readonly VITE_AMAP_KEY?: string;
}
