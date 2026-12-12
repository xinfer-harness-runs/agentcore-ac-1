import { randomBytes, randomInt, scryptSync, timingSafeEqual } from 'node:crypto';
import nodemailer from 'nodemailer';
import type { Db } from './db.js';

const SCRYPT_KEY_LENGTH = 32;

export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, SCRYPT_KEY_LENGTH);
  return `scrypt$${salt.toString('base64url')}$${hash.toString('base64url')}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  try {
    const salt = Buffer.from(parts[1], 'base64url');
    const expected = Buffer.from(parts[2], 'base64url');
    const actual = scryptSync(password, salt, expected.length);
    return expected.length === actual.length && timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

export function generateCode(): string {
  return randomInt(0, 1_000_000).toString().padStart(6, '0');
}

export function newToken(prefix: 'st' | 'at'): string {
  return `${prefix}_${randomBytes(18).toString('base64url')}`;
}

export function verifyTokenShape(token: string): boolean {
  return /^[A-Za-z0-9_-]{3,}$/.test(token);
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export interface Mailer {
  readonly provider: 'none' | 'test' | 'smtp';
  send(to: string, subject: string, text: string): Promise<void>;
}

export class TestMailer implements Mailer {
  readonly provider = 'test';
  private readonly memory: { to: string; subject: string; text: string }[] = [];

  constructor(private readonly db?: Db) {}

  async send(to: string, subject: string, text: string): Promise<void> {
    this.memory.push({ to, subject, text });
    if (this.db) await this.db.recordEmail(to, subject, text);
  }

  async list(to: string): Promise<{ to: string; subject: string; text: string }[]> {
    if (this.db) return this.db.listEmails(to);
    return this.memory.filter((mail) => mail.to === to);
  }
}

export class NoMailer implements Mailer {
  readonly provider = 'none';

  async send(): Promise<void> {
    // No email provider: the spec sends nothing.
  }
}

export class SmtpMailer implements Mailer {
  readonly provider = 'smtp';
  private readonly transport: nodemailer.Transporter;

  constructor(private readonly from: string, smtpUrl: string) {
    this.transport = nodemailer.createTransport(smtpUrl);
  }

  async send(to: string, subject: string, text: string): Promise<void> {
    await this.transport.sendMail({ from: this.from, to, subject, text });
  }
}

export function createMailer(db?: Db): Mailer {
  const provider = process.env.EMAIL_PROVIDER;
  if (provider === 'test') return new TestMailer(db);
  if (provider === 'smtp') {
    return new SmtpMailer(process.env.EMAIL_FROM || 'Guandan <no-reply@localhost>', process.env.SMTP_URL || 'smtp://localhost:25');
  }
  return new NoMailer();
}

export function emailProviderEnabled(): boolean {
  return process.env.EMAIL_PROVIDER === 'test' || process.env.EMAIL_PROVIDER === 'smtp';
}

export function turnstileSecret(): string | null {
  const site = process.env.TURNSTILE_SITE_KEY;
  const secret = process.env.TURNSTILE_SECRET_KEY;
  return site && secret ? secret : null;
}

export function turnstileSiteKey(): string | null {
  const site = process.env.TURNSTILE_SITE_KEY;
  const secret = process.env.TURNSTILE_SECRET_KEY;
  return site && secret ? site : null;
}

export async function verifyTurnstile(secret: string, token: string): Promise<boolean> {
  if (!token) return false;
  try {
    const body = new URLSearchParams({ secret, response: token });
    const response = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body,
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) return false;
    const result = (await response.json()) as { success?: boolean };
    return result.success === true;
  } catch {
    return false;
  }
}

export function signupCodeEmail(code: string): { subject: string; text: string } {
  return {
    subject: 'Your Guandan sign-up code',
    text: `Your Guandan code is ${code}. It is valid for 10 minutes.`,
  };
}

export function resetCodeEmail(code: string): { subject: string; text: string } {
  return {
    subject: 'Your Guandan password reset code',
    text: `Your Guandan code is ${code}. It is valid for 10 minutes.`,
  };
}

export function invitationEmail(
  inviterName: string,
  tableId: string,
  baseUrl: string,
): { subject: string; text: string } {
  return {
    subject: `${inviterName} invited you to a Guandan table`,
    text: `${inviterName} invited you to a private Guandan table: ${baseUrl}/tables/${tableId}`,
  };
}