import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeEach } from 'vitest';

await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);

// D1 state persists between tests in a file, so start every test from empty tables.
beforeEach(async () => {
  await env.DB.batch(
    [
      'events',
      'devices',
      'agents',
      'sites',
      'invites',
      'user_identities',
      'users',
      'companies',
    ].map((t) => env.DB.prepare(`DELETE FROM ${t}`)),
  );
});
