export interface EmailTemplate {
  readonly subject: string;
  readonly html: string;
  readonly text: string;
}

export type EmailValue = string | number | bigint;

export interface TopupApprovedDetails {
  amountIdr: EmailValue;
  tokens: EmailValue;
  tier: string;
}

export interface BalanceDetails {
  tier: string;
  balance: EmailValue;
}

const VERIFY_SUBJECT = 'Verify email';
const RESET_SUBJECT = 'Reset password';
const WELCOME_SUBJECT = 'Welcome to Kips AI';
const TOPUP_APPROVED_SUBJECT = 'Top-up approved';
const LOW_BALANCE_SUBJECT = 'Low balance';
const NEGATIVE_BALANCE_SUBJECT = 'Negative balance';

/** Escape a value before placing it in an HTML text node or attribute. */
export function escapeHtml(value: unknown): string {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/** Keep plain-text alternatives single-line and safe for mail clients and logs. */
function plainText(value: unknown): string {
  return String(value).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').replace(/[\r\n]+/g, ' ');
}

function layout(subject: string, contentHtml: string, contentText: string): EmailTemplate {
  const safeSubject = escapeHtml(subject);
  const text = ['Kips AI', plainText(subject), contentText, 'Kips AI'].join('\n\n');
  const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${safeSubject}</title>
  </head>
  <body style="margin:0;background:#f4f6f8;color:#17202a;font-family:Arial,Helvetica,sans-serif;line-height:1.5;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="width:100%;border-collapse:collapse;background:#f4f6f8;">
      <tr>
        <td align="center" style="padding:32px 16px;">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="width:100%;max-width:560px;border-collapse:collapse;background:#ffffff;border:1px solid #e2e8f0;border-radius:8px;">
            <tr>
              <td style="padding:28px 32px 8px;">
                <div style="color:#2563eb;font-size:20px;font-weight:700;letter-spacing:.02em;">Kips AI</div>
                <h1 style="margin:20px 0 12px;color:#17202a;font-size:24px;line-height:1.25;">${safeSubject}</h1>
              </td>
            </tr>
            <tr>
              <td style="padding:0 32px 32px;color:#334155;font-size:16px;">
                ${contentHtml}
              </td>
            </tr>
            <tr>
              <td style="padding:16px 32px 24px;border-top:1px solid #e2e8f0;color:#64748b;font-size:13px;">
                Kips AI
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
  return { subject, html, text };
}

function linkButton(url: string, label: string): string {
  return `<p style="margin:24px 0;"><a href="${escapeHtml(url)}" style="display:inline-block;padding:12px 18px;border-radius:6px;background:#2563eb;color:#ffffff;text-decoration:none;font-weight:700;">${escapeHtml(label)}</a></p>`;
}

export function verifyEmail(url: string): EmailTemplate {
  const safeUrl = plainText(url);
  return layout(
    VERIFY_SUBJECT,
    `<p>Please verify your email address to finish setting up your Kips AI account.</p>${linkButton(url, 'Verify email address')}<p style="font-size:13px;color:#64748b;">If the button does not work, copy and paste this link into your browser:</p><p style="font-size:13px;word-break:break-all;">${escapeHtml(url)}</p>`,
    `Please verify your email address to finish setting up your Kips AI account.\n\nVerify email address: ${safeUrl}`,
  );
}

export function resetPassword(url: string): EmailTemplate {
  const safeUrl = plainText(url);
  return layout(
    RESET_SUBJECT,
    `<p>Use the link below to reset your Kips AI password.</p>${linkButton(url, 'Reset password')}<p style="font-size:13px;color:#64748b;">If you did not request a password reset, you can ignore this email.</p><p style="font-size:13px;word-break:break-all;">${escapeHtml(url)}</p>`,
    `Use the link below to reset your Kips AI password.\n\nReset password: ${safeUrl}\n\nIf you did not request a password reset, you can ignore this email.`,
  );
}

export function welcome(name: string): EmailTemplate {
  const safeName = plainText(name);
  return layout(
    WELCOME_SUBJECT,
    `<p>Welcome to Kips AI, <strong>${escapeHtml(name)}</strong>.</p><p>Your account is ready. You can now manage your API keys, usage, and account balance from the portal.</p>`,
    `Welcome to Kips AI, ${safeName}.\n\nYour account is ready. You can now manage your API keys, usage, and account balance from the portal.`,
  );
}

export function topupApproved({ amountIdr, tokens, tier }: TopupApprovedDetails): EmailTemplate {
  const amount = plainText(amountIdr);
  const tokenCount = plainText(tokens);
  const safeTier = plainText(tier);
  return layout(
    TOPUP_APPROVED_SUBJECT,
    `<p>Your top-up was approved.</p><p><strong>Amount:</strong> Rp ${escapeHtml(amount)}<br><strong>Tokens:</strong> ${escapeHtml(tokenCount)}<br><strong>Tier:</strong> ${escapeHtml(tier)}</p>`,
    `Your top-up was approved.\n\nAmount: Rp ${amount}\nTokens: ${tokenCount}\nTier: ${safeTier}`,
  );
}

export function lowBalance({ tier, balance }: BalanceDetails): EmailTemplate {
  const safeTier = plainText(tier);
  const safeBalance = plainText(balance);
  return layout(
    LOW_BALANCE_SUBJECT,
    `<p>Your Kips AI balance is low.</p><p><strong>Tier:</strong> ${escapeHtml(tier)}<br><strong>Balance:</strong> ${escapeHtml(balance)}</p><p>Add funds before your next request if you need uninterrupted access.</p>`,
    `Your Kips AI balance is low.\n\nTier: ${safeTier}\nBalance: ${safeBalance}\n\nAdd funds before your next request if you need uninterrupted access.`,
  );
}

export function negativeBalance({ tier, balance }: BalanceDetails): EmailTemplate {
  const safeTier = plainText(tier);
  const safeBalance = plainText(balance);
  return layout(
    NEGATIVE_BALANCE_SUBJECT,
    `<p>Your Kips AI balance is negative.</p><p><strong>Tier:</strong> ${escapeHtml(tier)}<br><strong>Balance:</strong> ${escapeHtml(balance)}</p><p>New requests for this tier may be blocked until the balance is topped up.</p>`,
    `Your Kips AI balance is negative.\n\nTier: ${safeTier}\nBalance: ${safeBalance}\n\nNew requests for this tier may be blocked until the balance is topped up.`,
  );
}
