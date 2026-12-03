import { request } from './api.js';

export type ModelOverhead = { model: string; inputOverheadTokens: number; streamInputOverheadTokens: number; source: 'measured' | 'manual' };
export const overheadApi = {
  list: () => request<{ items: ModelOverhead[] }>('/api/owner/model-overhead'),
  save: (model: string, inputOverheadTokens: number, streamInputOverheadTokens: number) => request(`/api/owner/model-overhead/${encodeURIComponent(model)}`, 'PUT', { inputOverheadTokens, streamInputOverheadTokens }),
  reset: (model: string) => request(`/api/owner/model-overhead/${encodeURIComponent(model)}`, 'DELETE'),
};
