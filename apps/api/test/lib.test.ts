import { describe, expect, it } from 'vitest';
import { hashPassword, verifyPassword } from '../src/lib/crypto';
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

describe('password hashing', () => {
  it('verifies the right password only', async () => {
    const h = await hashPassword('s3cret');
    expect(h.startsWith('pbkdf2-sha256$100000$')).toBe(true);
    expect(await verifyPassword('s3cret', h)).toBe(true);
    expect(await verifyPassword('wrong', h)).toBe(false);
    expect(await verifyPassword('s3cret', 'garbage')).toBe(false);
  });
});
