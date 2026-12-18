export interface AiAccountWhitelistState {
  /** Valid account IDs currently whitelisted (deduplicated intersection with existing accounts). */
  activeWhitelist: string[];
  /** True when no whitelist restriction is configured (empty list means all accounts allowed). */
  isAllAccountsAllowed: boolean;
  /**
   * True when a non-empty whitelist is configured, accounts have finished loading,
   * and none of the configured account IDs still exist (e.g. previously allowed accounts
   * were deleted). In this state AI has access to zero accounts until the user selects
   * at least one account or explicitly chooses "All Accounts".
   */
  hasStaleEmptyWhitelist: boolean;
}

export function resolveAiAccountWhitelistState(
  configuredWhitelist: readonly string[],
  availableAccountIds: readonly string[],
  isAccountsLoading = false,
): AiAccountWhitelistState {
  const validSet = new Set(availableAccountIds);
  const seen = new Set<string>();
  const activeWhitelist: string[] = [];
  for (const id of configuredWhitelist) {
    if (validSet.has(id) && !seen.has(id)) {
      seen.add(id);
      activeWhitelist.push(id);
    }
  }
  const isAllAccountsAllowed = configuredWhitelist.length === 0;
  const hasStaleEmptyWhitelist =
    !isAccountsLoading && !isAllAccountsAllowed && activeWhitelist.length === 0;

  return {
    activeWhitelist,
    isAllAccountsAllowed,
    hasStaleEmptyWhitelist,
  };
}

/**
 * Computes the next `aiAllowedAccountIds` array when toggling a specific account chip.
 * Returns `null` when the click should be a no-op (specifically, preventing unselecting
 * the last active whitelisted account, which would otherwise silently reset to `[]` and
 * expand AI access to all accounts; switching to "All Accounts" must be explicit).
 */
export function computeNextAiAllowedAccountIds(
  configuredWhitelist: readonly string[],
  availableAccountIds: readonly string[],
  toggledAccountId: string,
): string[] | null {
  const { activeWhitelist, isAllAccountsAllowed } = resolveAiAccountWhitelistState(
    configuredWhitelist,
    availableAccountIds,
    false,
  );

  if (isAllAccountsAllowed) {
    return [toggledAccountId];
  }

  if (activeWhitelist.includes(toggledAccountId)) {
    if (activeWhitelist.length <= 1) {
      return null;
    }
    return activeWhitelist.filter((id) => id !== toggledAccountId);
  }

  return [...activeWhitelist, toggledAccountId];
}
