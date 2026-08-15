/** Width-ratio policy for the independent Browser Use split panel. */

/** Smallest ordinary Browser Use share. */
export const PANEL_RATIO_MIN = 0.1
/** Browser Use share that asks DSH to collapse its Workspace selection sidebar. */
export const WORKSPACE_SIDEBAR_COLLAPSE_THRESHOLD = 0.55
/** Hysteresis threshold below which a sidebar auto-collapsed by this plugin is restored. */
export const WORKSPACE_SIDEBAR_RESTORE_THRESHOLD = 0.48
/** Initial Browser Use share. */
export const PANEL_RATIO_DEFAULT = 0.35

/** Clamp one drag sample into the supported panel-ratio range. */
export function resolvePanelRatio(candidate: number): number {
  return Math.min(0.8, Math.max(PANEL_RATIO_MIN, candidate))
}
