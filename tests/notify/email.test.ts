import { test } from 'node:test';
import assert from 'node:assert/strict';
import nodemailer, { type SendMailOptions } from 'nodemailer';
import {
  negativeBalance,
  lowBalance,
  resetPassword,
  topupApproved,
  verifyEmail,
  welcome,
  type EmailTemplate,
} from '../../apps/api/src/notify/email.js';
import { createLogMailer, createSmtpMailer } from '../../apps/api/src/auth/mail.js';

const smtpEnv = {
  SMTP_HOST: 'smtp.example.test',
  SMTP_PORT: '2525',
  SMTP_USER: 'fixture-user',
  SMTP_PASSWORD: 'fixture-password',
  SMTP_FROM: 'Kips AI <no-reply@example.test>',
  SMTP_TLS: 'starttls',
};

function assertTemplate(template: EmailTemplate) {
  assert.ok(template.subject.length > 0);
  assert.match(template.html, /Kips AI/);
  assert.match(template.text, /Kips AI/);
  assert.match(template.html, /style=/);
  assert.doesNotMatch(template.html, /<img\b/i);
}

test('all email templates provide a shared inline-styled HTML and text alternative', () => {
  const templates = [
    verifyEmail('https://portal.example.test/verify?token=fixture-token'),
    resetPassword('https://portal.example.test/reset?token=fixture-token'),
    welcome('Ada'),
    topupApproved({ amountIdr: 50_000, tokens: 1_000_000, tier: 'regular' }),
    lowBalance({ tier: 'premium', balance: 12_345 }),
    negativeBalance({ tier: 'unrestricted', balance: -50 }),
  ];
  for (const template of templates) assertTemplate(template);

  assert.equal(verifyEmail('https://portal.example.test/verify?token=fixture-token').subject, 'Verify email');
  assert.equal(resetPassword('https://portal.example.test/reset?token=fixture-token').subject, 'Reset password');
  assert.equal(welcome('Ada').subject, 'Welcome to Kips AI');
  assert.equal(topupApproved({ amountIdr: 1, tokens: 2, tier: 'regular' }).subject, 'Top-up approved');
  assert.equal(lowBalance({ tier: 'regular', balance: 1 }).subject, 'Low balance');
  assert.equal(negativeBalance({ tier: 'regular', balance: -1 }).subject, 'Negative balance');
});

test('template interpolations are escaped in HTML', () => {
  const dangerous = `</strong><script>alert('x')</script>&"`;
  const templates = [
    verifyEmail(`https://portal.example.test/verify?next=${dangerous}`),
    resetPassword(`https://portal.example.test/reset?next=${dangerous}`),
    welcome(dangerous),
    topupApproved({ amountIdr: dangerous, tokens: dangerous, tier: dangerous }),
    lowBalance({ tier: dangerous, balance: dangerous }),
    negativeBalance({ tier: dangerous, balance: dangerous }),
  ];
  for (const template of templates) {
    assert.doesNotMatch(template.html, /<script>alert\('x'\)<\/script>/);
    assert.match(template.html, /&lt;\/strong&gt;&lt;script&gt;alert\(&#39;x&#39;\)&lt;\/script&gt;&amp;&quot;/);
  }
});

test('SMTP mailer keeps the Mailer URL API and renders auth templates with both alternatives', async () => {
  const jsonTransport = nodemailer.createTransport({ jsonTransport: true });
  const sent: SendMailOptions[] = [];
  const transport = {
    async sendMail(options: SendMailOptions) {
      sent.push(options);
      return jsonTransport.sendMail(options);
    },
  };
  const mailer = createSmtpMailer(smtpEnv, transport);
  const verifyUrl = 'https://portal.example.test/verify?token=fixture-token';
  const resetUrl = 'https://portal.example.test/reset?token=fixture-token';

  await mailer.send('verify@example.test', 'Verify email', verifyUrl);
  await mailer.send('reset@example.test', 'Reset password', resetUrl);
  assert.equal(sent.length, 2);
  assert.equal(sent[0].subject, 'Verify email');
  assert.equal(sent[1].subject, 'Reset password');
  assert.match(String(sent[0].html), /Verify email address/);
  assert.match(String(sent[0].text), /fixture-token/);
  assert.match(String(sent[1].html), /Reset password/);
  assert.match(String(sent[1].text), /fixture-token/);

  const custom = welcome('Ada');
  await mailer.sendTemplate('welcome@example.test', custom);
  assert.equal(sent[2].subject, custom.subject);
  assert.equal(sent[2].html, custom.html);
  assert.equal(sent[2].text, custom.text);

  await mailer.send('legacy@example.test', 'Legacy subject', 'legacy-url');
  assert.equal(sent[3].subject, 'Legacy subject');
  assert.equal(sent[3].text, 'legacy-url');
  assert.equal(sent[3].html, undefined);
});

test('log mailer logs only a masked recipient and subject', async () => {
  const messages: string[] = [];
  const originalInfo = console.info;
  console.info = (...args: unknown[]) => messages.push(args.join(' '));
  try {
    const mailer = createLogMailer();
    await mailer.send('alice@example.test', 'Verify email', 'https://portal.example.test/verify?token=secret-token');
    await mailer.sendTemplate('alice@example.test', topupApproved({ amountIdr: 50000, tokens: 123456, tier: 'regular' }));
  } finally {
    console.info = originalInfo;
  }

  assert.deepEqual(messages, [
    'email to a***@e***.test subject Verify email',
    'email to a***@e***.test subject Top-up approved',
  ]);
  assert.doesNotMatch(messages.join('\n'), /secret-token|50000|123456|regular/);
});
