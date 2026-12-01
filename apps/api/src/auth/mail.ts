import nodemailer from 'nodemailer';
import type { Mailer } from './auth.js';

export function createSmtpMailer(env: NodeJS.ProcessEnv): Mailer {
  const { SMTP_HOST: host, SMTP_PORT: port, SMTP_USER: user, SMTP_PASSWORD: pass, SMTP_FROM: from, SMTP_TLS: tls } = env;
  if (!host || !port || !user || !pass || !from || !['implicit', 'starttls'].includes(tls ?? '') || !/^\d+$/.test(port) || +port < 1 || +port > 65535) throw new Error('Invalid SMTP configuration');
  const transport = nodemailer.createTransport({ host, port: +port, secure: tls === 'implicit', requireTLS: tls === 'starttls', auth: { user, pass } });
  return { async send(to, subject, url) { await transport.sendMail({ from, to, subject, text: url }); } };
}
