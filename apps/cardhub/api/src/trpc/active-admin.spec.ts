import { isActiveAdmin } from './active-admin';

const BANNED_AT = new Date('2026-12-01T00:00:00.000Z');

describe('isActiveAdmin (item 29)', () => {
  it('is true only for an admin without an active ban', () => {
    expect(isActiveAdmin({ role: 'admin', bannedAt: null })).toBe(true);
  });

  it('is false for a banned admin', () => {
    expect(isActiveAdmin({ role: 'admin', bannedAt: BANNED_AT })).toBe(false);
  });

  it('is false for members, banned members, and no session', () => {
    expect(isActiveAdmin({ role: 'user', bannedAt: null })).toBe(false);
    expect(isActiveAdmin({ role: 'user', bannedAt: BANNED_AT })).toBe(false);
    expect(isActiveAdmin(null)).toBe(false);
    expect(isActiveAdmin(undefined)).toBe(false);
  });

  it('fails closed when the ban state was not loaded', () => {
    const withoutBan: { role: string; bannedAt: Date | null } = JSON.parse('{"role":"admin"}');
    expect(isActiveAdmin(withoutBan)).toBe(false);
  });
});
