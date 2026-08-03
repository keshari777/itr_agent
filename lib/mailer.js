/**
 * Outbound email (password reset, email verification).
 * Uses SMTP when configured (SMTP_HOST/SMTP_PORT/SMTP_USER/SMTP_PASS/MAIL_FROM);
 * otherwise logs the link to the server console so the flow is testable in dev.
 */
const nodemailer = require("nodemailer");

const APP_URL = (process.env.APP_URL || `http://localhost:${process.env.PORT || 3000}`).replace(/\/$/, "");

let transport = null;
if (process.env.SMTP_HOST) {
  transport = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT || 587),
    secure: Number(process.env.SMTP_PORT) === 465,
    auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined,
  });
}

async function send(to, subject, text) {
  if (!transport) {
    console.log(`\n[MAIL — SMTP not configured, printing instead]\nTo: ${to}\nSubject: ${subject}\n${text}\n`);
    return;
  }
  await transport.sendMail({
    from: process.env.MAIL_FROM || process.env.SMTP_USER,
    to,
    subject,
    text,
  });
}

async function sendPasswordReset(email, token) {
  const link = `${APP_URL}/?reset=${token}`;
  await send(
    email,
    "Reset your ITR AI Agent password",
    `We received a request to reset your password.\n\nOpen this link to set a new password (valid for 1 hour):\n${link}\n\nIf you did not request this, you can ignore this email.`
  );
}

async function sendVerification(email, token) {
  const link = `${APP_URL}/?verify=${token}`;
  await send(
    email,
    "Verify your email — ITR AI Agent",
    `Welcome! Please confirm your email address by opening this link (valid for 24 hours):\n${link}\n\nIf you did not create this account, you can ignore this email.`
  );
}

module.exports = { sendPasswordReset, sendVerification, smtpConfigured: !!transport };
