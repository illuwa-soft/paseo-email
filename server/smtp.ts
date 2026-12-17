import nodemailer from "nodemailer";
import type { OutgoingAttachment, SecurityMode } from "../shared/contracts";

export interface SmtpConfig {
  host: string;
  port: number;
  security: SecurityMode;
  username: string;
  password: string;
}

export interface SendMailPayload {
  fromName: string;
  fromEmail: string;
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  text: string;
  html?: string;
  inReplyTo?: string;
  references?: string[];
  attachments?: OutgoingAttachment[];
}

function createTransporter(config: SmtpConfig) {
  return nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.security === "tls",
    requireTLS: config.security === "starttls",
    ignoreTLS: config.security === "none",
    auth: {
      user: config.username,
      pass: config.password,
    },
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 30_000,
  });
}

export async function testSmtpConnection(config: SmtpConfig): Promise<void> {
  const transporter = createTransporter(config);
  try {
    await transporter.verify();
  } finally {
    transporter.close();
  }
}

function stripCrLf(value: string): string {
  return value.replace(/[\r\n]+/g, "");
}

export async function sendSmtpMail(
  config: SmtpConfig,
  payload: SendMailPayload,
): Promise<{ messageId: string; raw?: Buffer }> {
  const transporter = createTransporter(config);
  try {
    const sanitizedFromEmail = stripCrLf(payload.fromEmail).trim();
    if (!sanitizedFromEmail || /\s/.test(sanitizedFromEmail) || !sanitizedFromEmail.includes("@")) {
      throw new Error("Invalid sender email address");
    }
    const trimmedFromName = stripCrLf(payload.fromName).trim();
    const fromHeader = trimmedFromName
      ? { name: trimmedFromName, address: sanitizedFromEmail }
      : sanitizedFromEmail;

    const sanitizedInReplyTo = payload.inReplyTo
      ? stripCrLf(payload.inReplyTo).trim() || undefined
      : undefined;
    const sanitizedReferences = payload.references
      ?.map((ref) => stripCrLf(ref).trim())
      .filter(Boolean);

    const mailOptions = {
      from: fromHeader,
      to: payload.to.join(", "),
      cc: payload.cc && payload.cc.length > 0 ? payload.cc.join(", ") : undefined,
      bcc: payload.bcc && payload.bcc.length > 0 ? payload.bcc.join(", ") : undefined,
      subject: stripCrLf(payload.subject),
      text: payload.text,
      html: payload.html,
      inReplyTo: sanitizedInReplyTo,
      references: sanitizedReferences && sanitizedReferences.length > 0 ? sanitizedReferences : undefined,
      attachments: payload.attachments?.map((att) => ({
        filename: att.filename,
        content: Buffer.from(att.contentBase64, "base64"),
        contentType: att.contentType,
      })),
    };

    const info = await transporter.sendMail(mailOptions);
    const messageId =
      info.messageId || `<${Date.now()}.${Math.random().toString(36).slice(2)}@paseo-email>`;

    let raw: Buffer | undefined;
    try {
      const composer = nodemailer.createTransport({
        streamTransport: true,
        buffer: true,
        newline: "windows",
      });
      const compiled = await composer.sendMail({ ...mailOptions, messageId });
      if (Buffer.isBuffer(compiled.message)) {
        raw = compiled.message;
      } else if (typeof compiled.message === "string") {
        raw = Buffer.from(compiled.message, "utf8");
      }
    } catch {
      // Best-effort RFC 5322 raw copy for local Sent archive
    }

    return { messageId, raw };
  } finally {
    transporter.close();
  }
}
