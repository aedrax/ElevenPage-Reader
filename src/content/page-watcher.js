// ElevenPage Reader - Page Watcher
// Single-page apps (such as Shipyard) render and re-render their text after
// the content script starts, so paragraphs are re-read when the page settles.

const OWN_ELEMENT_SELECTOR = '[class^="elevenlabs-"], [class*=" elevenlabs-"]';

function isOwnNode(node) {
  const element = node.nodeType === 1 ? node : node.parentElement;
  return Boolean(element && element.closest(OWN_ELEMENT_SELECTOR));
}

function isOwnMutation(record) {
  if (isOwnNode(record.target)) return true;
  if (record.type !== 'childList') return false;
  const nodes = [...record.addedNodes, ...record.removedNodes];
  return nodes.length > 0 && nodes.every(node => node.nodeType === 1 && node.matches(OWN_ELEMENT_SELECTOR));
}

/**
 * Calls onChange once the page has stopped changing for delayMs.
 * Changes to the extension's own player and buttons are ignored.
 * @param {Document} doc
 * @param {() => void} onChange
 * @param {number} delayMs
 * @returns {() => void} Stops watching
 */
function watchPageChanges(doc, onChange, delayMs) {
  let timer = null;
  const observer = new MutationObserver((records) => {
    if (records.every(isOwnMutation)) return;
    clearTimeout(timer);
    timer = setTimeout(onChange, delayMs);
  });
  observer.observe(doc.body, { childList: true, subtree: true, characterData: true });
  return () => {
    clearTimeout(timer);
    observer.disconnect();
  };
}

/**
 * True when both parses found the same paragraph elements with the same text
 * @param {ParsedContent|null} a
 * @param {ParsedContent|null} b
 * @returns {boolean}
 */
function sameParagraphs(a, b) {
  if (!a || !b || a.paragraphs.length !== b.paragraphs.length) return false;
  return a.paragraphs.every((p, i) => p.element === b.paragraphs[i].element && p.text === b.paragraphs[i].text);
}

export { watchPageChanges, sameParagraphs };
