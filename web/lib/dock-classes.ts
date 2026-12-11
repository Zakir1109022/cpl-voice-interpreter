/**
 * Class names for a dock button. `mutedWhenOff` is for the microphone: off
 * means muted, which gets its own red state. A camera that is off stays neutral.
 */
export function dockButtonClass({ on, mutedWhenOff }: { on: boolean; mutedWhenOff: boolean }): string {
  if (on) return "dock-btn dock-btn--live";
  return mutedWhenOff ? "dock-btn dock-btn--muted" : "dock-btn";
}
