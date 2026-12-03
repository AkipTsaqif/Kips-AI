import nodemailer, { type SendMailOptions, type Transporter } from 'nodemailer';
import type { Mailer } from './auth.js';
import type { EmailTemplate } from '../notify/email.js';
import { resetPassword, verifyEmail } from '../notify/email.js';

export type MailTransport = Pick<Transporter, 'sendMail'>;

export interface TemplateMailer extends Mailer {
  sendTemplate(to: string, template: EmailTemplate): Promise<void>;
}

export type SmtpMailerOptions =
  | { transport?: MailTransport }
  | MailTransport;

function isTransport(value: SmtpMailerOptions | undefined): value is MailTransport {
  return Boolean(value && typeof value === 'object' && 'sendMail' in value && typeof value.sendMail === 'function');
}

function resolveTransport(options: SmtpMailerOptions | undefined, config: SendMailOptions): MailTransport {
  if (isTransport(options)) return options;
  if (options?.transport) return options.transport;
  return nodemailer.createTransport(config);
}

function maskEmail(email: string): string {
  const [local, domain, ...extra] = email.trim().split('@');
  if (!local || !domain || extra.length) return '[masked]';
  const labels = domain.split('.');
  if (labels.length < 2 || labels.some((label) => !label)) return '[masked]';
  return `${local[0]}***@${labels[0][0]}***.${labels.slice(1).join('.')}`;
}

function smtpConfig(env: NodeJS.ProcessEnv) {
  const { SMTP_HOST: host, SMTP_PORT: port, SMTP_USER: user, SMTP_PASSWORD: pass, SMTP_FROM: from, SMTP_TLS: tls } = env;
  if (!host || !port || !user || !pass || !from || !['implicit', 'starttls'].includes(tls ?? '') || !/^\d+$/.test(port) || +port < 1 || +port > 65535) {
    throw new Error('Invalid SMTP configuration');
  }
  return {
    host,
    port: +port,
    secure: tls === 'implicit',
    requireTLS: tls === 'starttls',
    auth: { user, pass },
    from,
  };
}

export function createSmtpMailer(env: NodeJS.ProcessEnv, options?: SmtpMailerOptions): TemplateMailer {
  const { from, ...transportConfig } = smtpConfig(env);
  const transport = resolveTransport(options, transportConfig);
  const sendTemplate = async (to: string, template: EmailTemplate) => {
    await transport.sendMail({ from, to, subject: template.subject, text: template.text, html: template.html });
  };
  return {
    async send(to, subject, url) {
      const template = subject === 'Verify email' ? verifyEmail(url) : subject === 'Reset password' ? resetPassword(url) : undefined;
      if (template) {
        await sendTemplate(to, template);
        return;
      }
      // Preserve the original Mailer contract for callers with another subject.
      await transport.sendMail({ from, to, subject, text: url });
    },
    sendTemplate,
  };
}

export function createLogMailer(): TemplateMailer {
  const log = (to: string, subject: string) => {
    const safeSubject = subject.replace(/(sk-|kips_|Bearer\s)[^\s]+/gi, '[redacted]').replace(/[\r\n]+/g, ' ');
    console.info(`email to ${maskEmail(to)} subject ${safeSubject}`);
  };
  return {
    async send(to, subject, _url) {
      log(to, subject);
    },
    async sendTemplate(to, template) {
      log(to, template.subject);
    },
  };
}
