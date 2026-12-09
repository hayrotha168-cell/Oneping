import { afterEach, describe, expect, it, vi } from 'vitest';
import { botUsername } from '../src/lib/telegram';
import { formatDuration, formatLocalTime } from '../src/lib/time';

describe('time formatting', () => {
  it('formats in Asia/Phnom_Penh (UTC+7)', () => {
    expect(formatLocalTime(Date.UTC(2026, 11, 31, 20, 5))).toBe('2027-01-01 03:05');
  });
  it('formats durations', () => {
    expect(formatDuration(42)).toBe('42s');
    expect(formatDuration(300)).toBe('5m');
    expect(formatDuration(4320)).toBe('1h 12m');
    expect(formatDuration(3600)).toBe('1h');
    expect(formatDuration(2 * 86_400 + 3 * 3600 + 4 * 60)).toBe('2d 3h 4m');
  });
});

describe('botUsername', () => {
  afterEach(() => vi.restoreAllMocks());
  it('prefers the configured name, else asks Telegram once per token', async () => {
    expect(await botUsername({ TELEGRAM_BOT_TOKEN: 't', TELEGRAM_BOT_USERNAME: '@my_bot' })).toBe(
      'my_bot',
    );
    const spy = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => Response.json({ ok: true, result: { username: 'nw_bot' } }));
    const env = { TELEGRAM_BOT_TOKEN: '123:abc', TELEGRAM_BOT_USERNAME: '' };
    expect(await botUsername(env)).toBe('nw_bot');
    expect(await botUsername(env)).toBe('nw_bot');
    expect(spy).toHaveBeenCalledTimes(1);
    expect(await botUsername({ TELEGRAM_BOT_TOKEN: '', TELEGRAM_BOT_USERNAME: '' })).toBeNull();
  });
});
