import { formatExact, tableDecimals } from '@/src/lib/format';
import type { Decimal } from '@/src/ledger/money';

/**
 * A number at body size, mono, all digits. `out` paints it --signal: use only for money going
 * out or money owed (DESIGN_STYLE §2.1).
 */
export function Amount({
  value,
  commodity,
  decimals,
  sign,
  out,
  strong,
  className,
}: {
  value: Decimal;
  commodity?: string;
  decimals?: number;
  sign?: 'auto' | 'always';
  out?: boolean;
  strong?: boolean;
  className?: string;
}) {
  const dp = decimals ?? (commodity ? tableDecimals(commodity) : 0);
  const cls = ['num', out ? 'out' : '', strong ? 'strong' : '', className ?? ''].filter(Boolean).join(' ');
  return <span className={cls}>{formatExact(value, { decimals: dp, sign })}</span>;
}
