import type { MessageSummary } from "../shared/contracts";

export interface MessageRef {
  accountId: string;
  id: string;
}

export interface SelectionNeighborSnapshot {
  key: string;
  afterKeys: string[];
  beforeKeys: string[];
}

export function getMessageKey(ref: MessageRef): string {
  return `${ref.accountId}:${ref.id}`;
}

export function isSameMessageRef(a: MessageRef | null | undefined, b: MessageRef | null | undefined): boolean {
  if (!a || !b) return false;
  return a.accountId === b.accountId && a.id === b.id;
}

export function resolveEffectiveAccountId(options: {
  accounts: readonly { id: string }[];
  selectedAccountId: string | null;
  unifiedFoldersEnabled: boolean;
}): string | null {
  const { accounts, selectedAccountId, unifiedFoldersEnabled } = options;
  if (accounts.length <= 1) return null;
  if (selectedAccountId && accounts.some((a) => a.id === selectedAccountId)) {
    return selectedAccountId;
  }
  return unifiedFoldersEnabled ? null : accounts[0].id;
}

export function resolveNotificationTargetAccountId(options: {
  accounts: readonly { id: string }[];
  currentAccountId: string | null;
  targetAccountId: string;
  unifiedFoldersEnabled: boolean;
}): string | null {
  const { accounts, currentAccountId, targetAccountId, unifiedFoldersEnabled } = options;
  if (accounts.length <= 1) return null;
  if (!unifiedFoldersEnabled) return targetAccountId;
  return currentAccountId && currentAccountId !== targetAccountId ? null : currentAccountId;
}

export function buildSelectionNeighborSnapshot(
  messages: readonly MessageSummary[],
  selected: MessageRef | null,
): SelectionNeighborSnapshot | null {
  if (!selected) return null;
  const idx = messages.findIndex(
    (msg) => msg.accountId === selected.accountId && msg.id === selected.id,
  );
  if (idx < 0) return null;

  const afterKeys: string[] = [];
  for (let i = idx + 1; i < messages.length; i += 1) {
    const msg = messages[i];
    if (msg.folder !== "drafts") {
      afterKeys.push(getMessageKey(msg));
    }
  }

  const beforeKeys: string[] = [];
  for (let i = idx - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    if (msg.folder !== "drafts") {
      beforeKeys.push(getMessageKey(msg));
    }
  }

  return {
    key: getMessageKey(selected),
    afterKeys,
    beforeKeys,
  };
}

export interface PickNextMessageOptions {
  visibleMessages: readonly MessageSummary[];
  deleted: MessageRef;
  excludedKeys?: ReadonlySet<string>;
  neighborSnapshot?: SelectionNeighborSnapshot | null;
}

/**
 * Picks the next readable message to auto-open after deleting a message.
 * Prefers the next message in the current visible order, falling back to the
 * previous message when deleting the last item. Skips drafts and any excluded
 * (in-flight or recently deleted) messages. If the deleted message is no longer
 * in visibleMessages (e.g. hidden by an unread filter or already refetched),
 * falls back to the recorded neighbor snapshot for that message.
 */
export function pickNextMessageAfterDelete({
  visibleMessages,
  deleted,
  excludedKeys,
  neighborSnapshot,
}: PickNextMessageOptions): MessageSummary | null {
  const deletedKey = getMessageKey(deleted);
  const isEligible = (msg: MessageSummary): boolean => {
    if (msg.folder === "drafts") return false;
    const key = getMessageKey(msg);
    if (key === deletedKey) return false;
    if (excludedKeys?.has(key)) return false;
    return true;
  };

  const idx = visibleMessages.findIndex(
    (msg) => msg.accountId === deleted.accountId && msg.id === deleted.id,
  );

  if (idx >= 0) {
    for (let i = idx + 1; i < visibleMessages.length; i += 1) {
      if (isEligible(visibleMessages[i])) {
        return visibleMessages[i];
      }
    }
    for (let i = idx - 1; i >= 0; i -= 1) {
      if (isEligible(visibleMessages[i])) {
        return visibleMessages[i];
      }
    }
    return null;
  }

  if (neighborSnapshot && neighborSnapshot.key === deletedKey) {
    const eligibleByKey = new Map<string, MessageSummary>();
    for (const msg of visibleMessages) {
      if (isEligible(msg)) {
        eligibleByKey.set(getMessageKey(msg), msg);
      }
    }
    for (const key of neighborSnapshot.afterKeys) {
      const candidate = eligibleByKey.get(key);
      if (candidate) return candidate;
    }
    for (const key of neighborSnapshot.beforeKeys) {
      const candidate = eligibleByKey.get(key);
      if (candidate) return candidate;
    }
  }

  return null;
}
