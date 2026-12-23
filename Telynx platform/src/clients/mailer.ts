import nodemailer from "nodemailer";
import type { Env } from "../config/env.js";
import { errorMessage, logger } from "../lib/logger.js";

export interface Mailer {
  readonly configured: boolean;
  send(input: { to: string; subject: string; text: string }): Promise<boolean>;
}

export function createMailer(env: Env): Mailer {
  const configured = Boolean(env.SMTP_HOST && env.SMTP_USER && env.SMTP_PASSWORD);
  if (!configured) {
    return { configured: false, send: async () => false };
  }

  const transport = nodemailer.createTransport({
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    secure: env.SMTP_SECURE,
    auth: { user: env.SMTP_USER, pass: env.SMTP_PASSWORD },
    connectionTimeout: 10_000,
    socketTimeout: 20_000,
  });

  return {
    configured: true,
    async send({ to, subject, text }) {
      try {
        await transport.sendMail({
          from: env.SMTP_FROM ?? env.SMTP_USER,
          to,
          // Header values come from guests in some messages, so line breaks are removed.
          subject: subject.replace(/[\r\n]+/g, " ").slice(0, 200),
          text,
        });
        return true;
      } catch (err) {
        logger.error("Email could not be sent", { message: errorMessage(err) });
        return false;
      }
    },
  };
}
