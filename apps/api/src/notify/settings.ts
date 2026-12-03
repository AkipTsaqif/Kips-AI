import type { Pool } from 'pg';

export const DEFAULT_OVERAGE_SPIKE_TOKENS = 100_000;
export const DEFAULT_ALERT_SETTINGS = { overageSpikeTokens: DEFAULT_OVERAGE_SPIKE_TOKENS, overageAlertsEnabled: true, negativeBalanceAlertsEnabled: true };
export type AlertSettingsInput = typeof DEFAULT_ALERT_SETTINGS;
export type AlertSettings = AlertSettingsInput & { effectiveAt: Date; ownerAccountId: string };

export function createAlertSettings(database: Pool) {
  let cached: { value: AlertSettings | null; until: number } | undefined;
  let generation = 0;
  return {
    async get(): Promise<AlertSettings | null> {
      if (cached && cached.until > Date.now()) return cached.value;
      const currentGeneration = generation;
      const result = await database.query('SELECT overage_spike_tokens, overage_alerts_enabled, negative_balance_alerts_enabled, owner_id, effective_at FROM owner_alert_setting ORDER BY version DESC LIMIT 1');
      const row = result.rows[0];
      const value = row ? { overageSpikeTokens: Number(row.overage_spike_tokens), overageAlertsEnabled: row.overage_alerts_enabled as boolean, negativeBalanceAlertsEnabled: row.negative_balance_alerts_enabled as boolean, ownerAccountId: row.owner_id as string, effectiveAt: row.effective_at as Date } : null;
      if (generation === currentGeneration) cached = { value, until: Date.now() + 30_000 };
      return value;
    },
    async save(ownerId: string, settings: AlertSettingsInput) {
      await database.query('INSERT INTO owner_alert_setting (owner_id, overage_spike_tokens, overage_alerts_enabled, negative_balance_alerts_enabled) VALUES ($1, $2, $3, $4)', [ownerId, settings.overageSpikeTokens, settings.overageAlertsEnabled, settings.negativeBalanceAlertsEnabled]);
      generation++;
      cached = undefined;
    },
  };
}
