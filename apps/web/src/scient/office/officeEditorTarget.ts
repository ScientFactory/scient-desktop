/** Whether a key was pressed in an Office file open for editing, which marks itself with `data-office-editor`. */
export const isOfficeEditorTarget = (target: EventTarget | null): boolean =>
  target instanceof Element && target.closest("[data-office-editor]") !== null;
