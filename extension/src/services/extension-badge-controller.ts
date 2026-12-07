/**
 * Composes named global and per-tab alerts for the extension action's badge.
 */
export class ExtensionBadgeController {
    private readonly _action: BadgeAction;
    private readonly _globalAlerts = new Set<string>();
    private readonly _tabAlerts = new Map<string, number[]>();

    constructor(action: BadgeAction) {
        this._action = action;
    }

    setGlobalAlert(reason: string, alerting: boolean) {
        if (alerting) {
            this._globalAlerts.add(reason);
        } else {
            this._globalAlerts.delete(reason);
        }

        this._action.setBadgeText({ text: this._globalAlerts.size > 0 ? '!' : '' });
    }

    /**
     * Sets a '!' badge on the given tabs and releases previously badged tabs to the global badge.
     *
     * Released tabs need a null text: a tab-specific text overrides the global badge, so `''`
     * would hide it instead of letting it show through.
     */
    setTabAlerts(reason: string, tabIds: number[]) {
        const previous = this._tabAlerts.get(reason) ?? [];
        if (tabIds.length > 0) {
            this._tabAlerts.set(reason, tabIds);
        } else {
            this._tabAlerts.delete(reason);
        }

        const badgedTabIds = new Set([...this._tabAlerts.values()].flat());
        for (const tabId of new Set([...previous, ...tabIds])) {
            // The tab can close before the browser applies the update.
            void Promise.resolve(
                this._action.setBadgeText({ tabId, text: badgedTabIds.has(tabId) ? '!' : null })
            ).catch(() => undefined);
        }
    }
}

export interface BadgeAction {
    setBadgeText(details: { text?: string | null; tabId?: number }): unknown;
}
