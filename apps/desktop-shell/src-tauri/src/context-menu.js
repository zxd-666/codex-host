(() => {
  if (window.top !== window) return;
  window.addEventListener("contextmenu", (event) => {
    // Let page-specific menus and native editing/link/media menus keep their actions.
    if (event.defaultPrevented || !(event.target instanceof Element)) return;
    if (
      event.target.closest(
        "input, textarea, select, a, button, img, video, audio, canvas, iframe, object, embed",
      ) ||
      event.target.isContentEditable ||
      !window.getSelection()?.isCollapsed
    ) {
      return;
    }
    const invoke = window.__TAURI_INTERNALS__?.invoke;
    if (!invoke) return;
    event.preventDefault();
    invoke("show_page_menu", { x: event.clientX, y: event.clientY }).catch(() => {});
  });
})();
