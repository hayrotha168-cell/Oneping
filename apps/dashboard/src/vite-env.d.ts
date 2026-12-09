/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** API base for the dashboard's own requests. Empty = same origin. */
  readonly VITE_API_URL?: string;
  /** API URL shown to installers on the Install tab (what the agent should use). */
  readonly VITE_AGENT_API_URL?: string;
  /** Google Maps JavaScript API browser key (restricted by HTTP referrer). Empty = no maps. */
  readonly VITE_GOOGLE_MAPS_API_KEY?: string;
  /** Map ID for advanced markers; defaults to Google's DEMO_MAP_ID. */
  readonly VITE_GOOGLE_MAPS_MAP_ID?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
