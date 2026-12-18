import nodemailer from "nodemailer";
import type { EmailAddress, MessageDetail } from "../shared/contracts";

export interface ExportAttachmentInput {
  filename: string;
  contentType: string;
  content: Buffer;
}

function stripCrLf(value: string): string {
  return value.replace(/[\r\n]+/g, "");
}

type NodemailerAddress = { name: string; address: string } | string;

function toNodemailerAddress(addr: EmailAddress): NodemailerAddress | undefined {
  const name = addr.name ? stripCrLf(addr.name).trim() : "";
  const address = stripCrLf(addr.address).trim();
  if (!address || address.startsWith("@")) return undefined;
  return name ? { name, address } : address;
}

function toNodemailerAddressList(
  addrs?: readonly EmailAddress[],
): NodemailerAddress[] | undefined {
  if (!addrs || addrs.length === 0) return undefined;
  const mapped = addrs
    .map(toNodemailerAddress)
    .filter((entry): entry is NodemailerAddress => entry !== undefined);
  return mapped.length > 0 ? mapped : undefined;
}

export async function synthesizeEmlBuffer(
  detail: MessageDetail,
  attachments: readonly ExportAttachmentInput[] = [],
): Promise<Buffer> {
  const composer = nodemailer.createTransport({
    streamTransport: true,
    buffer: true,
    newline: "windows",
  });

  const parsedDate = detail.date ? new Date(detail.date) : null;
  const validDate = parsedDate && !Number.isNaN(parsedDate.getTime()) ? parsedDate : undefined;

  const messageId = detail.messageId ? stripCrLf(detail.messageId).trim() || undefined : undefined;
  const inReplyTo = detail.inReplyTo ? stripCrLf(detail.inReplyTo).trim() || undefined : undefined;
  const references = detail.references
    ?.map((ref) => stripCrLf(ref).trim())
    .filter(Boolean);

  const compiled = await composer.sendMail({
    from: toNodemailerAddress(detail.from),
    replyTo: toNodemailerAddressList(detail.replyTo),
    to: toNodemailerAddressList(detail.to),
    cc: toNodemailerAddressList(detail.cc),
    bcc: toNodemailerAddressList(detail.bcc),
    subject: stripCrLf(detail.subject),
    date: validDate,
    messageId,
    inReplyTo,
    references: references && references.length > 0 ? references : undefined,
    text: detail.text,
    html: detail.html ?? undefined,
    attachments:
      attachments.length > 0
        ? attachments.map((att) => ({
            filename: att.filename,
            content: att.content,
            contentType: att.contentType || "application/octet-stream",
          }))
        : undefined,
  });

  if (Buffer.isBuffer(compiled.message)) {
    return compiled.message;
  }
  return Buffer.from(String(compiled.message ?? ""), "utf8");
}
