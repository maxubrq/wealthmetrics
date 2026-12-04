/** Choosing the match rule for a statement line (pure; the database part is in rules-db.ts). */
import type { Decimal } from '../money';
import { fold, loose } from './text';

export interface MatchRule {
  id: number;
  pattern: string;
  kind: 'contains' | 'regex';
  source: string | null;
  accountId: number | null;
  sign: -1 | 1 | null;
  counterAccountId: number;
  priority: number;
  autoApprove: boolean;
  enabled: boolean;
}

export interface LineForRules {
  source: string;
  accountId: number;
  amount: Decimal;
  description: string;
}

/**
 * Throws on a regex that does not compile. Text is compared without accents and case; a
 * "contains" pattern also ignores punctuation ("grab food" matches "GRAB*FOOD").
 */
export function compilePattern(rule: Pick<MatchRule, 'pattern' | 'kind'>): (description: string) => boolean {
  if (rule.kind === 'regex') {
    const re = new RegExp(rule.pattern, 'iu');
    return (t) => re.test(fold(t));
  }
  const needle = loose(rule.pattern);
  return (t) => loose(t).includes(needle);
}

export function ruleMatches(rule: MatchRule, line: LineForRules): boolean {
  if (!rule.enabled) return false;
  if (rule.source !== null && rule.source !== line.source) return false;
  if (rule.accountId !== null && rule.accountId !== line.accountId) return false;
  if (rule.sign !== null && rule.sign !== line.amount.s) return false;
  try {
    return compilePattern(rule)(line.description);
  } catch {
    return false;
  }
}

/**
 * The first rule that matches, by priority (lower first) then id. `usable` filters out rules
 * whose counter account cannot take this line (another book, a placeholder).
 */
export function pickRule(rules: MatchRule[], line: LineForRules, usable: (r: MatchRule) => boolean = () => true): MatchRule | null {
  const ordered = [...rules].sort((a, b) => a.priority - b.priority || a.id - b.id);
  return ordered.find((r) => ruleMatches(r, line) && usable(r)) ?? null;
}
