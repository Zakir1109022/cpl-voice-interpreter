/**
 * True only when both the press and the click landed on the dialog element
 * itself (its backdrop). A drag that starts inside the panel and ends on the
 * backdrop also fires its click on the dialog, so the press target is checked
 * too; otherwise selecting the meeting link could close the panel and lose it.
 */
export function isBackdropClick(pressTarget: unknown, clickTarget: unknown, dialog: unknown): boolean {
  return pressTarget !== null && pressTarget === dialog && clickTarget === dialog;
}
