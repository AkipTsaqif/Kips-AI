import { request } from './api.js';

export type AlertSettings = { overageSpikeTokens: number; overageAlertsEnabled: boolean; negativeBalanceAlertsEnabled: boolean };
export const alertSettingsApi = {
  get: () => request<{ current: (AlertSettings & { effectiveAt: string; ownerAccountId: string }) | null; defaults: AlertSettings }>('/api/owner/alert-settings'),
  save: (settings: AlertSettings) => request('/api/owner/alert-settings', 'POST', settings),
};
