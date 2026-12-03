export const PORTAL_ROUTES = ['/', '/top-up', '/keys', '/usage', '/playground', '/owner/payments', '/owner/pricing', '/owner/models', '/reset'] as const;
export function isPortalRoute(path: string): boolean { return (PORTAL_ROUTES as readonly string[]).includes(path); }
