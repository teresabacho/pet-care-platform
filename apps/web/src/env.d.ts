/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** API base: absolute (http://localhost:3000) or same-origin path (/api). */
  readonly VITE_API_URL?: string
  /** Traccar Client server address shown in the phone setup instruction (default <origin>/osmand). */
  readonly VITE_OSMAND_URL?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
