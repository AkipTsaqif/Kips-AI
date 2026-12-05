export const PORTAL_ROUTES = ['/', '/top-up', '/keys', '/usage', '/activity', '/playground', '/models', '/docs', '/owner/payments', '/owner/pricing', '/owner/models', '/owner/alerts', '/reset'] as const;
export function isPortalRoute(path: string): boolean { return (PORTAL_ROUTES as readonly string[]).includes(path); }
