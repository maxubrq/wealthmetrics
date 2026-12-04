import { pairAllowed } from './transfer';
import { describe, expect, it } from 'vitest';
import { Decimal } from '../money';
import { externalIds } from './external-id';
import { dueDates, nextDueAfter, nthDue } from './recurrence';
import { pickRule, type MatchRule } from './rules';
import { fold, suggestPattern } from './text';
import { dayDiff, transferFee } from './transfer';

const d = (s: string) => new Decimal(s);

describe('text', () => {
  it('folds Vietnamese text', () => {
    expect(fold('  Chuyển  tiền ĐIỆN Lực ')).toBe('chuyen tien dien luc');
  });
  it('suggests a pattern without numbers and codes', () => {
    expect(suggestPattern('GRAB*FOOD 12345 HCM 02/11')).toBe('grab food hcm');
    expect(suggestPattern('NETFLIX.COM 11/2026')).toBe('netflix com');
  });
});

describe('external ids', () => {
  const line = { occurredOn: '2026-11-01', amount: '-50000', description: 'Ca phe', ref: null, balanceAfter: null };
  it('uses the bank reference, scoped to the account', () => {
    expect(externalIds(7, [{ ...line, ref: 'FT1' }])).toEqual(['a7:ref:FT1']);
    expect(externalIds(7, [{ ...line, ref: 'FT1' }, { ...line, ref: 'FT1', amount: '-3300' }])).toEqual(['a7:ref:FT1', 'a7:ref:FT1#1']);
  });
  it('hashes the fields and numbers identical lines', () => {
    const ids = externalIds(7, [line, line, { ...line, description: 'Cà phê' }]);
    expect(ids[0]).toMatch(/^a7:h:[0-9a-f]{40}#0$/);
    expect(ids[1]).toBe(ids[0]?.replace('#0', '#1'));
    expect(ids[2]).toBe(ids[0]?.replace('#0', '#2')); // accents do not make a line different
    expect(externalIds(8, [line])[0]).not.toBe(ids[0]);
    expect(externalIds(7, [line])).toEqual([ids[0]]); // stable across imports
  });
});

describe('match rules', () => {
  const rule = (over: Partial<MatchRule>): MatchRule => ({
    id: 1, pattern: 'grab', kind: 'contains', source: null, accountId: null, sign: null,
    counterAccountId: 100, priority: 100, autoApprove: false, enabled: true, ...over,
  });
  const line = { source: 'csv', accountId: 7, amount: d('-120000'), description: 'GRAB*FOOD Quận 1' };

  it('takes the lowest priority number first, then the oldest rule', () => {
    const rules = [rule({ id: 1, priority: 50, counterAccountId: 101 }), rule({ id: 2, priority: 10, counterAccountId: 102 }), rule({ id: 3, priority: 10, counterAccountId: 103 })];
    expect(pickRule(rules, line)?.id).toBe(2);
  });
  it('respects scope, sign, enabled and the usable filter', () => {
    expect(pickRule([rule({ source: 'vib' })], line)).toBeNull();
    expect(pickRule([rule({ accountId: 8 })], line)).toBeNull();
    expect(pickRule([rule({ sign: 1 })], line)).toBeNull();
    expect(pickRule([rule({ sign: -1 })], line)?.id).toBe(1);
    expect(pickRule([rule({ enabled: false })], line)).toBeNull();
    expect(pickRule([rule({ id: 1 }), rule({ id: 2, priority: 200 })], line, (r) => r.id === 2)?.id).toBe(2);
  });
  it('matches accent-free, and regex on folded text; a broken regex matches nothing', () => {
    expect(pickRule([rule({ pattern: 'Quận 1' })], line)).not.toBeNull();
    expect(pickRule([rule({ kind: 'regex', pattern: '^grab\\*food' })], line)).not.toBeNull();
    expect(pickRule([rule({ kind: 'regex', pattern: '(' })], line)).toBeNull();
  });
});

describe('transfer pairing', () => {
  it('pairs equal amounts, or amounts that differ by the printed fee', () => {
    expect(transferFee({ amount: d('-1000'), fee: null }, { amount: d('1000'), fee: null })).toEqual({ fee: d('0'), on: null });
    expect(transferFee({ amount: d('-1000'), fee: d('20') }, { amount: d('980'), fee: null })).toEqual({ fee: d('20'), on: 'out' });
    expect(transferFee({ amount: d('-1000'), fee: null }, { amount: d('995'), fee: d('5') })).toEqual({ fee: d('5'), on: 'in' });
    expect(transferFee({ amount: d('-1000'), fee: d('10') }, { amount: d('980'), fee: null })).toBeNull();
    expect(transferFee({ amount: d('1000'), fee: null }, { amount: d('1000'), fee: null })).toBeNull();
  });
  it('counts days', () => {
    expect(dayDiff('2026-11-30', '2026-12-03')).toBe(3);
  });
});

describe('recurrence', () => {
  it('clamps month ends and keeps the original day afterwards', () => {
    expect([0, 1, 2, 3].map((k) => nthDue('2026-01-31', 'monthly', 1, k))).toEqual(['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30']);
    expect(nthDue('2024-02-29', 'yearly', 1, 1)).toBe('2025-02-28');
    expect(nthDue('2026-11-30', 'weekly', 2, 1)).toBe('2026-12-14');
    expect(nthDue('2026-11-15', 'monthly', 3, 1)).toBe('2027-02-15');
  });
  it('lists due dates in a window and stops at the end date', () => {
    const r = { startOn: '2026-10-05', freq: 'monthly' as const, interval: 1, endOn: '2027-01-31' };
    expect(dueDates(r, '2026-11-01', '2027-03-01')).toEqual(['2026-11-05', '2026-12-05', '2027-01-05']);
    expect(nextDueAfter(r, '2026-11-05')).toBe('2026-12-05');
  });
});

describe('pairAllowed', () => {
  const tcb = { institution: 'Techcombank', name: 'Techcombank' };
  const vib = { institution: 'VIB', name: 'VIB VND' };
  it('null pairs with anything, none with nothing, institution only with that bank (loose)', () => {
    expect(pairAllowed(null, tcb)).toBe(true);
    expect(pairAllowed('none', tcb)).toBe(false);
    expect(pairAllowed('institution:techcom', tcb)).toBe(true);
    expect(pairAllowed('institution:vib', tcb)).toBe(false);
    expect(pairAllowed('institution:VIB', vib)).toBe(true);
    expect(pairAllowed('institution:vib', { institution: null, name: 'Tiền mặt VND' })).toBe(false);
  });
});
