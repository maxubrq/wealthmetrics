/** What happens after a scheduled event (interest date, maturity, loan instalment) is approved. */
import type { Sql, Tx } from '@/src/db/client';
import { accrueBonds, afterBondApproved, scheduleBonds } from './bonds';
import { accrueDeposits, afterDepositApproved, scheduleDeposits } from './deposits';
import { depreciateAssets } from './depreciation';
import { afterLoanApproved, scheduleLoans } from './loans';
import { inTransaction } from './transactions';
import type { IsoDate } from './types';

export async function afterScheduleApproved(tx: Tx, key: string, transactionId: number): Promise<void> {
  if (key.startsWith('deposit:')) await afterDepositApproved(tx, key);
  else if (key.startsWith('bond:')) await afterBondApproved(tx, key, transactionId);
  else if (key.startsWith('loan:')) {
    const [t] = await tx<{ on: string }[]>`select occurred_on::text as on from wm_transactions where id = ${transactionId}`;
    await afterLoanApproved(tx, key, t?.on ?? '9999-12-31');
  }
}

/**
 * The daily job: month-end accruals through `today`, then interest dates, coupons and maturities
 * due within the horizon into the inbox. Idempotent.
 */
export async function runSchedules(sql: Sql, today: IsoDate, horizonDays = 31): Promise<{ accruals: number; proposals: number }> {
  return inTransaction(sql, async (tx) => {
    const accruals = (await accrueDeposits(tx, today)) + (await accrueBonds(tx, today)) + (await depreciateAssets(tx, today));
    const proposals = (await scheduleDeposits(tx, today, horizonDays)) + (await scheduleBonds(tx, today, horizonDays)) + (await scheduleLoans(tx, today, horizonDays));
    return { accruals, proposals };
  });
}