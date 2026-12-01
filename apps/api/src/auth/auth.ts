import { betterAuth } from 'better-auth';
import type { Pool } from 'pg';

export interface Mailer { send(to: string, subject: string, url: string): Promise<void> }
export function createAuth(database: Pool, baseURL: string, secret: string, google: { clientId: string; clientSecret: string }, mailer: Mailer) {
  return betterAuth({
    database, baseURL, secret, logger: { disabled: true }, onAPIError: { throw: true },
    plugins: [{ id: 'verified-google-email', init(ctx) {
      const provider = ctx.socialProviders.find((item) => item.id === 'google');
      if (!provider) throw new Error('Google provider missing');
      const getUserInfo = provider.getUserInfo.bind(provider);
      provider.getUserInfo = async (tokens) => {
        const result = await getUserInfo(tokens);
        return result?.user.emailVerified === true ? result : null;
      };
    } }],
    emailAndPassword: { enabled: true, requireEmailVerification: true, revokeSessionsOnPasswordReset: true,
      sendResetPassword: async ({ user, url }) => mailer.send(user.email, 'Reset password', url) },
    emailVerification: { sendOnSignUp: true, sendVerificationEmail: async ({ user, url }) => mailer.send(user.email, 'Verify email', url) },
    socialProviders: { google },
    account: { accountLinking: { enabled: true, disableImplicitLinking: true, allowDifferentEmails: false } },
  });
}
export type Auth = ReturnType<typeof createAuth>;
