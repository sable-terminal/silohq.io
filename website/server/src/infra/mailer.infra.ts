// Sending mail through the organisation's SMTP server. The transport is the only thing that knows the password.

import nodemailer from 'nodemailer';
import type { MailConfig } from '../config/index.config.ts';

export interface Mail {
  to: string;
  /** Others to copy, such as the team member a consultation is with. */
  cc?: string | undefined;
  replyTo: string;
  subject: string;
  text: string;
}

export interface Mailer {
  send(mail: Mail): Promise<void>;
}

export function createSmtpMailer(config: MailConfig): Mailer {
  const transport = nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.security === 'tls',
    requireTLS: config.security === 'starttls',
    ignoreTLS: config.security === 'none',
    ...(config.auth === undefined ? {} : { auth: { user: config.auth.user, pass: config.auth.password } }),
  });
  return {
    async send(mail) {
      await transport.sendMail({ from: config.from, to: mail.to, ...(mail.cc === undefined ? {} : { cc: mail.cc }), replyTo: mail.replyTo, subject: mail.subject, text: mail.text });
    },
  };
}
