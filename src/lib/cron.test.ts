import { describe, expect, it } from 'vitest';
import { cronAuthorized } from './cron';

const secret = 'a-long-random-cron-secret';

describe('cron authorisation', () => {
  it('accepts only the exact bearer secret', () => {
    expect(cronAuthorized(`Bearer ${secret}`, secret)).toBe(true);
    expect(cronAuthorized(`Bearer ${secret}x`, secret)).toBe(false);
    expect(cronAuthorized(secret, secret)).toBe(false);
    expect(cronAuthorized(null, secret)).toBe(false);
  });
  it('refuses everything when the secret is missing or too short', () => {
    expect(cronAuthorized('Bearer ', undefined)).toBe(false);
    expect(cronAuthorized('Bearer ', '')).toBe(false);
    expect(cronAuthorized('Bearer short', 'short')).toBe(false);
  });
});
