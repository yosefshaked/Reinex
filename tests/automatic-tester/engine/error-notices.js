// Runs inside each tested document. Record visible errors even when they disappear
// before the next Playwright assertion or screenshot.
export function observeErrorNotices() {
  if (window !== window.top) return;
  const selector = '[data-sonner-toast][data-type="error"], [role="alert"][class*="destructive"], [role="alert"][class*="text-red-"]';
  const seen = new WeakMap();
  function inspect(node) {
    const element = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
    if (!element) return;
    const notice = element.closest(selector);
    const candidates = notice ? [notice] : element.querySelectorAll(selector);
    for (const candidate of candidates) {
      if (!candidate.isConnected || !candidate.getClientRects().length) continue;
      const text = candidate.innerText.trim().slice(0, 1200);
      if (!text || seen.get(candidate) === text) continue;
      seen.set(candidate, text);
      void window.recordTesterErrorNotice(text);
    }
  }
  new MutationObserver(records => {
    for (const record of records) {
      if (record.type === 'childList') {
        if (record.target.parentElement?.closest(selector)) inspect(record.target);
        for (const node of record.addedNodes) inspect(node);
      } else {
        inspect(record.target);
      }
    }
  }).observe(document, { subtree: true, childList: true, characterData: true, attributes: true,
    attributeFilter: ['data-type', 'class', 'role', 'hidden'] });
}
