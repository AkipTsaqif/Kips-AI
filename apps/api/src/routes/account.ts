import type { FastifyInstance } from 'fastify';
import { formatUnits } from '../billing/fixed.js';
import type { AppContext } from '../context.js';

export function registerAccount(app: FastifyInstance, ctx: AppContext) {
  // Tells the portal which navigation to show. Owner routes still enforce access on the server.
  app.get('/api/account', { preHandler: [ctx.requireReadOrigin, ctx.requireVerifiedSession] }, async request => {
    const current = (await ctx.session(request))!;
    return {
      id: current.user.id,
      email: current.user.email,
      isOwner: Boolean(ctx.options.ownerAccountId) && current.user.id === ctx.options.ownerAccountId,
      models: [...(await ctx.modelRoute())].map(([id, route]) => ({ id, tier: route.tier })),
    };
  });

}

export function registerBalance(app: FastifyInstance, ctx: AppContext) {
  app.get('/api/balance', { preHandler: [ctx.requireReadOrigin, ctx.requireVerifiedSession] }, async request => {
    const current = (await ctx.session(request))!;
    const result = await ctx.database.query('SELECT tier, credits FROM customer_tier_balance WHERE user_id = $1', [current.user.id]);
    const balances = Object.fromEntries(result.rows.map(row => [row.tier, formatUnits(BigInt(row.credits))]));
    return { balances, availableCredits: balances.regular };
  });
}
