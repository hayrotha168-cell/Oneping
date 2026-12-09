/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** API base for the dashboard's own requests. Empty = same origin. */
  readonly VITE_API_URL?: string;
  /** API URL shown to installers on the Install tab (what the agent should use). */
  readonly VITE_AGENT_API_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

/** Build timestamp baked in by vite.config.ts ("dev" in the dev server). */
declare const __BUILD_ID__: string;
