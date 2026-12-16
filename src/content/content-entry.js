// ElevenPage Reader - Content Script Entry Point
// This file is bundled by esbuild into dist/content.js

import { parsePageContent, parseRange } from './text-parser.js';

import { HighlightManager } from './highlight-manager.js';
import { injectButtons, removeButtons } from './paragraph-buttons.js';
import { FloatingPlayer, MessageType, PlaybackStatus } from './floating-player.js';
import { watchPageChanges, sameParagraphs } from './page-watcher.js';
import { setupSelectionButton, removeSelectionButton } from './selection-button.js';

const PAGE_SETTLE_MS = 500;

// ============================================================================
// CONTENT SCRIPT STATE AND MAIN LOGIC
// ============================================================================

let contentState = {
  initialized: false,
  parsedContent: null,
  highlightManager: null,
  floatingPlayer: null,
  currentPlaybackState: { status: PlaybackStatus.IDLE, speed: 1.0 },
  stopWatching: null,
  // While a selection plays, the page's paragraphs wait here
  pageContent: null,
  selectionStarted: false
};

/**
 * Check if auto-start is enabled in storage
 * Defaults to true if not set or on error
 * @returns {Promise<boolean>}
 */
async function shouldAutoStart() {
  return new Promise((resolve) => {
    if (typeof chrome !== 'undefined' && chrome.storage) {
      chrome.storage.local.get(['autoStart'], (result) => {
        // Default to true if not set
        resolve(result.autoStart !== false);
      });
    } else {
      // Default to true if chrome.storage is not available
      resolve(true);
    }
  });
}

async function sendMessage(message) {
  return new Promise((resolve) => {
    if (typeof chrome !== 'undefined' && chrome.runtime) {
      chrome.runtime.sendMessage(message, (response) => resolve(response || {}));
    } else {
      resolve({});
    }
  });
}

/**
 * Wait for content to be available on dynamically-rendered pages (SPAs like Angular, React)
 * Retries parsing with exponential backoff, or uses MutationObserver as fallback
 */
async function waitForContent(maxAttempts = 5, initialDelay = 500) {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const parsed = parsePageContent(document);
    if (parsed && parsed.paragraphs.length > 0) {
      console.log(`ElevenPage Reader: Found content on attempt ${attempt}`);
      return parsed;
    }

    if (attempt < maxAttempts) {
      const delay = initialDelay * attempt;
      console.log(`ElevenPage Reader: No content found, retrying in ${delay}ms (attempt ${attempt}/${maxAttempts})`);
      await new Promise(resolve => setTimeout(resolve, delay));
    }
  }

  // Final fallback: wait for DOM mutations that might indicate content loading
  return new Promise((resolve) => {
    console.log('ElevenPage Reader: Using MutationObserver to wait for content...');
    let resolved = false;

    const observer = new MutationObserver(() => {
      if (resolved) return;
      const parsed = parsePageContent(document);
      if (parsed && parsed.paragraphs.length > 0) {
        resolved = true;
        observer.disconnect();
        console.log('ElevenPage Reader: Found content via MutationObserver');
        resolve(parsed);
      }
    });

    observer.observe(document.body, { childList: true, subtree: true });

    // Timeout after 10 seconds
    setTimeout(() => {
      if (!resolved) {
        resolved = true;
        observer.disconnect();
        console.log('ElevenPage Reader: Timeout waiting for content');
        resolve(null);
      }
    }, 10000);
  });
}

async function initialize() {
  if (contentState.initialized) {
    console.log('ElevenPage Reader: Already initialized');
    return;
  }
  console.log('ElevenPage Reader: Initializing content script');
  try {
    contentState.parsedContent = await waitForContent();
    if (!contentState.parsedContent || contentState.parsedContent.paragraphs.length === 0) {
      console.log('ElevenPage Reader: No readable content found on page');
      return;
    }
    console.log(`ElevenPage Reader: Found ${contentState.parsedContent.paragraphs.length} paragraphs`);

    // Send total paragraphs count to service worker for auto-continue boundary checking
    const totalParagraphs = contentState.parsedContent.paragraphs.length;
    await sendMessage({
      type: MessageType.SET_TOTAL_PARAGRAPHS,
      payload: { totalParagraphs }
    });

    contentState.highlightManager = new HighlightManager();
    contentState.highlightManager.setParsedContent(contentState.parsedContent);
    injectButtons(contentState.parsedContent.paragraphs);
    contentState.floatingPlayer = new FloatingPlayer();
    contentState.floatingPlayer.show();

    const response = await sendMessage({ type: MessageType.GET_STATE });
    if (response && response.success && response.state) {
      contentState.currentPlaybackState = response.state;
      contentState.floatingPlayer.updatePlaybackState(response.state);
      if (response.state.speed) contentState.floatingPlayer.updateSpeed(response.state.speed);
    }

    contentState.stopWatching = watchPageChanges(document, refreshParagraphs, PAGE_SETTLE_MS);
    contentState.initialized = true;
    console.log('ElevenPage Reader: Content script initialized successfully');
  } catch (error) {
    console.error('ElevenPage Reader: Error initializing content script:', error);
  }
}

/**
 * Re-reads paragraphs after the page re-renders or navigates in place.
 * Skipped during playback so paragraph indices stay stable while reading.
 */
function refreshParagraphs() {
  if (contentState.pageContent) return;
  if (contentState.currentPlaybackState.status !== PlaybackStatus.IDLE) return;
  const parsed = parsePageContent(document);
  if (sameParagraphs(parsed, contentState.parsedContent)) return;

  contentState.parsedContent = parsed;
  contentState.highlightManager.setParsedContent(parsed);
  removeButtons();
  injectButtons(parsed.paragraphs);
  sendMessage({
    type: MessageType.SET_TOTAL_PARAGRAPHS,
    payload: { totalParagraphs: parsed.paragraphs.length }
  });
}

/**
 * Plays only the selected text. Its paragraphs replace the page's until
 * playback returns to idle, so auto-continue stops at the selection's end.
 * @param {Range} range
 */
async function playRange(range) {
  const selection = parseRange(document, range);
  if (selection.paragraphs.length === 0) return;

  if (!contentState.highlightManager) {
    contentState.highlightManager = new HighlightManager();
  }
  if (!contentState.floatingPlayer) {
    contentState.floatingPlayer = new FloatingPlayer();
  }
  contentState.floatingPlayer.show();

  if (!contentState.pageContent) {
    contentState.pageContent = contentState.parsedContent || { paragraphs: [] };
  }
  contentState.selectionStarted = false;
  contentState.parsedContent = selection;
  contentState.highlightManager.setParsedContent(selection);
  removeButtons();

  await sendMessage({
    type: MessageType.SET_TOTAL_PARAGRAPHS,
    payload: { totalParagraphs: selection.paragraphs.length }
  });
  await sendMessage({
    type: MessageType.JUMP_TO_PARAGRAPH,
    payload: { paragraphIndex: 0, text: selection.paragraphs[0].text }
  });
}

function restorePageContent() {
  const page = contentState.pageContent;
  contentState.pageContent = null;
  contentState.selectionStarted = false;
  contentState.parsedContent = page;
  contentState.highlightManager.setParsedContent(page);
  injectButtons(page.paragraphs);
  sendMessage({
    type: MessageType.SET_TOTAL_PARAGRAPHS,
    payload: { totalParagraphs: page.paragraphs.length }
  });
}

/**
 * Clean up all content script resources
 * Called on page navigation or unload
 */
function cleanup() {
  console.log('ElevenPage Reader: Cleaning up content script');

  // Clear all highlights
  if (contentState.highlightManager) {
    contentState.highlightManager.clearHighlights();
    contentState.highlightManager = null;
  }

  if (contentState.stopWatching) {
    contentState.stopWatching();
    contentState.stopWatching = null;
  }

  // Remove paragraph buttons
  removeButtons();
  removeSelectionButton();

  // Destroy floating player
  if (contentState.floatingPlayer) {
    contentState.floatingPlayer.destroy();
    contentState.floatingPlayer = null;
  }

  contentState.parsedContent = null;
  contentState.pageContent = null;
  contentState.selectionStarted = false;

  // Reset state
  contentState.initialized = false;
  contentState.currentPlaybackState = { status: PlaybackStatus.IDLE, speed: 1.0 };
}

function handleHighlightUpdate(message) {
  if (!contentState.highlightManager || !contentState.parsedContent) return;
  const { currentTime, alignment, paragraphIndex } = message;
  if (alignment && typeof currentTime === 'number') {
    contentState.highlightManager.updateFromTimestamp(currentTime, alignment, paragraphIndex || 0);
  }
}

/**
 * Handle GET_NEXT_PARAGRAPH message from service worker
 * Returns the text content and index of the requested paragraph
 * @param {Object} message - Message containing paragraphIndex
 * @returns {Object} Response with success, text, paragraphIndex, or error
 */
function handleGetNextParagraph(message) {
  const { paragraphIndex } = message;

  // Validate that we have parsed content
  if (!contentState.parsedContent || !contentState.parsedContent.paragraphs) {
    return { success: false, error: 'No parsed content available' };
  }

  const paragraphs = contentState.parsedContent.paragraphs;

  // Validate paragraph index
  if (typeof paragraphIndex !== 'number' || paragraphIndex < 0 || paragraphIndex >= paragraphs.length) {
    return { success: false, error: 'Invalid paragraph index' };
  }

  const paragraph = paragraphs[paragraphIndex];

  // Extract text from paragraph sentences
  const text = paragraph.sentences.map(s => s.text).join(' ');

  if (!text || text.trim().length === 0) {
    return { success: false, error: 'Paragraph has no text content' };
  }

  return { success: true, text, paragraphIndex };
}

function handlePlaybackStateChange(message) {
  const { state: playbackState } = message;
  if (!playbackState) return;

  // Update local state
  contentState.currentPlaybackState = playbackState;

  // Update floating player UI on state change
  if (contentState.floatingPlayer) {
    contentState.floatingPlayer.updatePlaybackState(playbackState);
    if (playbackState.speed) {
      contentState.floatingPlayer.updateSpeed(playbackState.speed);
    }
  }

  // Clear highlights when playback stops
  if (playbackState.status === PlaybackStatus.IDLE && contentState.highlightManager) {
    contentState.highlightManager.clearHighlights();
  }

  // Jumping to a selection stops playback first, so the idle that comes
  // before the selection starts must not end it
  if (contentState.pageContent) {
    if (playbackState.status !== PlaybackStatus.IDLE) {
      contentState.selectionStarted = true;
    } else if (contentState.selectionStarted) {
      restorePageContent();
    }
  }

  console.log('ElevenPage Reader: State synchronized -', playbackState.status);
}

function setupMessageListener() {
  if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
    chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
      switch (message.type) {
        case MessageType.INITIALIZE:
          // Handle manual initialization request
          (async () => {
            if (!contentState.initialized) {
              await initialize();
            }
            sendResponse({ success: true, initialized: contentState.initialized });
          })();
          return true; // Keep channel open for async response
        case MessageType.HIGHLIGHT_UPDATE:
          handleHighlightUpdate(message);
          sendResponse({ received: true });
          break;
        case MessageType.PLAYBACK_STATE_CHANGE:
          handlePlaybackStateChange(message);
          sendResponse({ received: true });
          break;
        case MessageType.GET_NEXT_PARAGRAPH:
          const response = handleGetNextParagraph(message);
          sendResponse(response);
          break;
        case MessageType.SHOW_PLAYER:
          if (contentState.floatingPlayer) {
            contentState.floatingPlayer.show();
          }
          sendResponse({ success: true });
          break;
        default:
          sendResponse({ received: true });
      }
      return true;
    });
  }
}

function setupVisibilityListener() {
  document.addEventListener('visibilitychange', () => {
    // Optionally pause when tab becomes hidden
  });
}

/**
 * Setup listener for page unload/navigation
 * Stops playback and cleans up resources when user navigates away
 */
function setupUnloadListener() {
  // Handle page unload (closing tab or navigating away)
  window.addEventListener('beforeunload', () => {
    // Stop playback if currently playing or paused
    if (contentState.currentPlaybackState.status !== PlaybackStatus.IDLE) {
      // Use synchronous approach for beforeunload
      try {
        sendMessage({ type: MessageType.STOP });
      } catch (e) {
        // Ignore errors during unload
      }
    }
    cleanup();
  });

  // Handle page hide (for bfcache scenarios)
  window.addEventListener('pagehide', (event) => {
    if (contentState.currentPlaybackState.status !== PlaybackStatus.IDLE) {
      sendMessage({ type: MessageType.STOP });
    }
    // Only cleanup if page is not being cached
    if (!event.persisted) {
      cleanup();
    }
  });
}

/**
 * Conditionally initialize based on auto-start setting
 */
async function conditionalInitialize() {
  const autoStart = await shouldAutoStart();
  if (autoStart) {
    await initialize();
  } else {
    console.log('ElevenPage Reader: Auto-start disabled, waiting for manual activation');
  }
}

// Initialize
setupMessageListener();
setupSelectionButton(playRange);
setupVisibilityListener();
setupUnloadListener();

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', conditionalInitialize);
} else {
  conditionalInitialize();
}

console.log('ElevenPage Reader content script loaded');
