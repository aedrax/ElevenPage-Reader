// ElevenPage Reader - Selection Button
// Shows a play button beside selected text. Like the paragraph button, it is
// one element under document.body; the page's own DOM is never changed.

const BUTTON_CLASS = 'elevenlabs-selection-button';
const BUTTON_VISIBLE_CLASS = 'elevenlabs-selection-button-visible';

let button = null;
let selectedRange = null;
let onPlay = null;

function hide() {
  if (button) button.classList.remove(BUTTON_VISIBLE_CLASS);
  selectedRange = null;
}

function showForSelection(event) {
  if (event && event.target && event.target.closest && event.target.closest(`.${BUTTON_CLASS}`)) return;

  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0 || !selection.toString().trim()) {
    hide();
    return;
  }

  selectedRange = selection.getRangeAt(0).cloneRange();
  const rect = selectedRange.getBoundingClientRect();
  button.style.left = `${rect.right + window.scrollX + 4}px`;
  button.style.top = `${rect.top + window.scrollY - 4}px`;
  // Last in body so it stacks above the floating player at the same z-index
  document.body.appendChild(button);
  button.classList.add(BUTTON_VISIBLE_CLASS);
}

function handleClick(event) {
  event.preventDefault();
  event.stopPropagation();
  const range = selectedRange;
  hide();
  if (range && onPlay) onPlay(range);
}

/**
 * Adds the selection play button to the page
 * @param {(range: Range) => void} play - Called with the selected range
 */
function setupSelectionButton(play) {
  if (button) return;
  onPlay = play;

  button = document.createElement('button');
  button.className = BUTTON_CLASS;
  button.type = 'button';
  button.setAttribute('aria-label', 'Play selection');
  button.title = 'Play selection';
  button.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" width="12" height="12"><path d="M8 5v14l11-7z"/></svg>';
  // Keep the selection when the button is pressed
  button.addEventListener('mousedown', event => event.preventDefault());
  button.addEventListener('click', handleClick);
  document.body.appendChild(button);

  document.addEventListener('mouseup', showForSelection);
  document.addEventListener('keyup', showForSelection);
}

function removeSelectionButton() {
  if (!button) return;
  document.removeEventListener('mouseup', showForSelection);
  document.removeEventListener('keyup', showForSelection);
  button.remove();
  button = null;
  selectedRange = null;
  onPlay = null;
}

export { setupSelectionButton, removeSelectionButton };
