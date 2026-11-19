/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** API base: absolute (http://localhost:3000) or same-origin path (/api). */
  readonly VITE_API_URL?: string
  /** Traccar Client server address shown in the phone setup instruction (default <origin>/osmand). */
  readonly VITE_OSMAND_URL?: string
  /** 1 = every map without street, city or place names (label-free base map); unset = normal OSM. */
  readonly VITE_MAP_HIDE_LABELS?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
