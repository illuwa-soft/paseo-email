import type { RemoteOpKind, StoredFolder } from "../shared/contracts";

export interface RemoteOpFailedPayload {
  op?: RemoteOpKind;
  subject?: string;
  affectedCount?: number;
  targetFolder?: StoredFolder;
  targetMailbox?: string;
  error?: string;
}

const MAX_SUBJECT_DISPLAY_LEN = 48;

function formatSubjectForToast(raw: string | undefined, fallback: string): string {
  const cleaned = (raw ?? "").replace(/\s+/g, " ").trim();
  if (!cleaned) return fallback;
  if (cleaned.length <= MAX_SUBJECT_DISPLAY_LEN) return cleaned;
  return `${cleaned.slice(0, MAX_SUBJECT_DISPLAY_LEN - 1)}…`;
}

export interface RemoteSyncTranslator {
  (key: "account.syncError" | "mail.noSubject"): string;
  (
    key: "mail.remoteSyncFailedEmptyTrash" | "mail.remoteSyncFailedEmptySpam",
    params: { error: string },
  ): string;
  (
    key: "mail.remoteSyncFailedMove",
    params: { subject: string; folder: string; error: string },
  ): string;
  (
    key: "mail.remoteSyncFailedMoveBatch",
    params: { subject: string; count: number; others: number; folder: string; error: string },
  ): string;
  (
    key: "mail.remoteSyncFailedDelete" | "mail.remoteSyncFailedFlag",
    params: { subject: string; error: string },
  ): string;
  (
    key: "mail.remoteSyncFailedDeleteBatch" | "mail.remoteSyncFailedFlagBatch",
    params: { subject: string; count: number; others: number; error: string },
  ): string;
}

export function formatRemoteOpFailedToast(
  event: RemoteOpFailedPayload,
  t: RemoteSyncTranslator,
  resolveFolderLabel: (folder?: StoredFolder, remoteMailbox?: string) => string,
): string {
  const error = event.error?.trim() || t("account.syncError");
  const count = Math.max(1, event.affectedCount ?? 1);
  const subject = formatSubjectForToast(event.subject, t("mail.noSubject"));

  if (event.op === "emptyTrash") {
    return t("mail.remoteSyncFailedEmptyTrash", { error });
  }
  if (event.op === "emptySpam") {
    return t("mail.remoteSyncFailedEmptySpam", { error });
  }
  if (event.op === "move") {
    const folder = resolveFolderLabel(event.targetFolder, event.targetMailbox);
    if (count > 1) {
      return t("mail.remoteSyncFailedMoveBatch", {
        subject,
        count,
        others: count - 1,
        folder,
        error,
      });
    }
    return t("mail.remoteSyncFailedMove", { subject, folder, error });
  }
  if (event.op === "delete") {
    if (count > 1) {
      return t("mail.remoteSyncFailedDeleteBatch", {
        subject,
        count,
        others: count - 1,
        error,
      });
    }
    return t("mail.remoteSyncFailedDelete", { subject, error });
  }

  if (count > 1) {
    return t("mail.remoteSyncFailedFlagBatch", {
      subject,
      count,
      others: count - 1,
      error,
    });
  }
  return t("mail.remoteSyncFailedFlag", { subject, error });
}
