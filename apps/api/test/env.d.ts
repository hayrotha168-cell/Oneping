import type { D1Migration } from 'cloudflare:test';

declare global {
  interface Env {
    TEST_MIGRATIONS: D1Migration[];
  }
  namespace Cloudflare {
    interface Env {
      TEST_MIGRATIONS: D1Migration[];
      JWT_SECRET: string;
      TELEGRAM_BOT_TOKEN: string;
    }
  }
}
