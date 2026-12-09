import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { ApiError } from '@netwatch/shared';
import { detectOfflineSites, sendDailyReports } from './cron';
import { ValidationError } from './lib/http';
import { adminRoutes } from './routes/admin';
import { authRoutes } from './routes/auth';
import { agentRoutes } from './routes/agent';
import { telegramWebhook } from './routes/telegramLink';
import type { AppEnv } from './types';

export type { AppEnv } from './types';

export const app = new Hono<AppEnv>();

app.get('/api/health', (c) => c.json({ ok: true }));
app.route('/api/agent', agentRoutes);
app.route('/api/auth', authRoutes);
app.route('/api/admin', adminRoutes);
app.route('/api/telegram', telegramWebhook);

app.notFound((c) => c.json<ApiError>({ error: 'Not found' }, 404));

app.onError((err, c) => {
  if (err instanceof ValidationError) {
    return c.json<ApiError>({ error: 'Validation failed', issues: err.issues }, 400);
  }
  if (err instanceof HTTPException) {
    return c.json<ApiError>({ error: err.message }, err.status);
  }
  console.error('unhandled error', err instanceof Error ? err.message : err);
  return c.json<ApiError>({ error: 'Internal server error' }, 500);
});

export default {
  fetch: app.fetch,
  async scheduled(controller, env, ctx) {
    ctx.waitUntil(detectOfflineSites(env, controller.scheduledTime));
    ctx.waitUntil(sendDailyReports(env, controller.scheduledTime));
  },
} satisfies ExportedHandler<Env>;
