import type { AppContext } from '../context.js';
import { DEFAULT_ALERT_SETTINGS } from '../notify/settings.js';
import { maskEmail } from '../notify/triggers.js';

export function notifyAfterSettle(ctx: AppContext, accountId: string, settlement: Awaited<ReturnType<AppContext['billing']['settleUsage']>>) {
  if (!ctx.alerts || !settlement.newlySettled) return;
  const alerts = ctx.alerts;
  void Promise.resolve().then(async () => {
    const settings = await ctx.alertSettings.get() ?? DEFAULT_ALERT_SETTINGS;
    if (settings.negativeBalanceAlertsEnabled && settlement.balance < 0n) {
      void Promise.resolve().then(async () => {
        const user = await ctx.database.query('SELECT email FROM "user" WHERE id = $1', [accountId]);
        await alerts.onNegativeBalance(accountId, maskEmail(user.rows[0]?.email ?? ''), settlement.tier, Number(settlement.balance) / 1_000_000);
      }).catch(() => {});
    }
    if (settings.overageAlertsEnabled && settings.overageSpikeTokens > 0 && settlement.overage >= BigInt(settings.overageSpikeTokens) * 1_000_000n) {
      void Promise.resolve().then(() => alerts.onOverageSpike(accountId, settlement.tier, Number(settlement.overage) / 1_000_000)).catch(() => {});
    }
  }).catch(() => {});
}
