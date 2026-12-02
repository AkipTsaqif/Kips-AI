export const PORTAL_ROUTES = ['/', '/top-up', '/keys', '/usage', '/owner/payments', '/owner/pricing', '/reset'] as const;
export function isPortalRoute(path: string): boolean { return (PORTAL_ROUTES as readonly string[]).includes(path); }
