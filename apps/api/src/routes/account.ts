import type { FastifyInstance } from 'fastify';
import { formatSignedUnits } from '../billing/fixed.js';
import type { AppContext } from '../context.js';

export function registerAccount(app: FastifyInstance, ctx: AppContext) {
  // Tells the portal which navigation to show. Owner routes still enforce access on the server.
  app.get('/api/account', { preHandler: [ctx.requireReadOrigin, ctx.requireVerifiedSession] }, async request => {
    const current = (await ctx.session(request))!;
    return {
      id: current.user.id,
      email: current.user.email,
      isOwner: Boolean(ctx.ownerId()) && current.user.id === ctx.ownerId(),
      models: await Promise.all([...(await ctx.modelRoute())].map(async ([id, route]) => ({ id, tier: route.tier, ...await ctx.overhead.get(id) }))),
    };
  });

}

export function registerBalance(app: FastifyInstance, ctx: AppContext) {
  app.get('/api/balance', { preHandler: [ctx.requireReadOrigin, ctx.requireVerifiedSession] }, async request => {
    const current = (await ctx.session(request))!;
    const result = await ctx.database.query('SELECT tier, credits FROM customer_tier_balance WHERE user_id = $1', [current.user.id]);
    const balances = Object.fromEntries(result.rows.map(row => [row.tier, formatSignedUnits(BigInt(row.credits))]));
    return { balances, availableCredits: balances.regular };
  });
}
