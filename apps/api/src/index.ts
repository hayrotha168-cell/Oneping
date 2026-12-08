import { Hono } from 'hono';

export type AppEnv = { Bindings: Env };

const app = new Hono<AppEnv>();

app.get('/api/health', (c) => c.json({ ok: true }));

export default {
  fetch: app.fetch,
  async scheduled(_controller: ScheduledController, _env: Env, _ctx: ExecutionContext) {
    // Site offline/online detection is implemented in Phase 1.
  },
} satisfies ExportedHandler<Env>;
