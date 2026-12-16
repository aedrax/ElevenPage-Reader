// ElevenPage Reader - Highlight Manager
// Manages visual highlighting synchronized with audio playback.
// Highlights are CSS Custom Highlight API ranges: the page DOM is never
// modified, so editors such as ProseMirror never see a change to save.

import { buildTextIndex, rangeFromIndex, rangeForElement } from './text-parser.js';

/**
 * Highlight registry name for the sentence being read (styled with ::highlight())
 */
const SENTENCE_HIGHLIGHT_NAME = 'elevenlabs-sentence';

/**
 * Highlight registry name for the word being spoken
 */
const WORD_HIGHLIGHT_NAME = 'elevenlabs-word';

function setHighlight(name, range) {
  const registry = globalThis.CSS && globalThis.CSS.highlights;
  if (!registry || typeof globalThis.Highlight !== 'function') return;
  if (range) {
    registry.set(name, new globalThis.Highlight(range));
  } else {
    registry.delete(name);
  }
}

function deleteHighlight(name) {
  const registry = globalThis.CSS && globalThis.CSS.highlights;
  if (registry) registry.delete(name);
}

/**
 * Highlight Manager class
 * Manages sentence and word highlighting during audio playback
 */
class HighlightManager {
  constructor() {
    /** @type {ParsedContent|null} */
    this.parsedContent = null;

    /** @type {number} */
    this.currentParagraphIndex = -1;

    /** @type {number} */
    this.currentSentenceIndex = -1;

    /** @type {number} */
    this.currentWordIndex = -1;

    /** Text index of the paragraph being read, rebuilt when the DOM changes */
    this.textIndex = null;
    this.textIndexParagraph = -1;
  }

  /**
   * Sets the parsed content for highlighting
   * @param {ParsedContent} parsedContent - Parsed page content
   */
  setParsedContent(parsedContent) {
    this.parsedContent = parsedContent;
    this.textIndex = null;
    this.textIndexParagraph = -1;
  }

  /**
   * Highlights a sentence at the given indices
   * @param {number} paragraphIndex - Index of the paragraph
   * @param {number} sentenceIndex - Index of the sentence within the paragraph
   */
  highlightSentence(paragraphIndex, sentenceIndex) {
    const sentence = this._sentence(paragraphIndex, sentenceIndex);
    if (!sentence) return;

    const range = this._range(paragraphIndex, sentence.startIndex, sentence.endIndex);
    setHighlight(SENTENCE_HIGHLIGHT_NAME, range);
    this.currentParagraphIndex = paragraphIndex;
    this.currentSentenceIndex = sentenceIndex;

    if (range) this._scrollIntoViewIfNeeded(range);
  }

  /**
   * Highlights a word at the given indices
   * @param {number} paragraphIndex - Index of the paragraph
   * @param {number} sentenceIndex - Index of the sentence within the paragraph
   * @param {number} wordIndex - Index of the word within the sentence
   */
  highlightWord(paragraphIndex, sentenceIndex, wordIndex) {
    const sentence = this._sentence(paragraphIndex, sentenceIndex);
    const word = sentence && sentence.words[wordIndex];
    if (!word) return;

    const start = sentence.startIndex + word.charStartIndex;
    setHighlight(WORD_HIGHLIGHT_NAME, this._range(paragraphIndex, start, start + word.text.length));
    this.currentWordIndex = wordIndex;

    if (paragraphIndex !== this.currentParagraphIndex ||
        sentenceIndex !== this.currentSentenceIndex) {
      this.highlightSentence(paragraphIndex, sentenceIndex);
    }
  }

  /**
   * Clears all highlights from the page
   */
  clearHighlights() {
    deleteHighlight(SENTENCE_HIGHLIGHT_NAME);
    deleteHighlight(WORD_HIGHLIGHT_NAME);
    this.textIndex = null;
    this.textIndexParagraph = -1;
    this.currentParagraphIndex = -1;
    this.currentSentenceIndex = -1;
    this.currentWordIndex = -1;
  }

  /**
   * Updates highlights based on current audio timestamp and alignment data
   * @param {number} currentTime - Current audio playback time in seconds
   * @param {AlignmentData} alignmentData - Alignment data from ElevenLabs API
   * @param {number} [paragraphOffset=0] - Starting paragraph index for the current audio
   */
  updateFromTimestamp(currentTime, alignmentData, paragraphOffset = 0) {
    if (!alignmentData || !this.parsedContent) {
      return;
    }

    const position = this._findPositionFromTimestamp(currentTime, alignmentData, paragraphOffset);

    if (position) {
      this.highlightWord(position.paragraphIndex, position.sentenceIndex, position.wordIndex);
    }
  }

  /**
   * Finds the word position from a timestamp using alignment data
   * @param {number} currentTime - Current audio time in seconds
   * @param {AlignmentData} alignmentData - Alignment data from ElevenLabs
   * @param {number} paragraphOffset - Starting paragraph index
   * @returns {{paragraphIndex: number, sentenceIndex: number, wordIndex: number}|null}
   * @private
   */
  _findPositionFromTimestamp(currentTime, alignmentData, paragraphOffset) {
    if (!alignmentData || !alignmentData.characters ||
        !alignmentData.character_start_times_seconds) {
      return null;
    }

    const { characters, character_start_times_seconds, character_end_times_seconds } = alignmentData;

    // Find the character index at the current time
    let charIndex = -1;
    for (let i = 0; i < character_start_times_seconds.length; i++) {
      const startTime = character_start_times_seconds[i];
      const endTime = character_end_times_seconds ? character_end_times_seconds[i] :
                      (i + 1 < character_start_times_seconds.length ?
                       character_start_times_seconds[i + 1] : startTime + 0.1);

      if (currentTime >= startTime && currentTime < endTime) {
        charIndex = i;
        break;
      }
    }

    if (charIndex < 0) {
      // If past all characters, use the last one
      if (currentTime >= character_start_times_seconds[character_start_times_seconds.length - 1]) {
        charIndex = characters.length - 1;
      } else {
        return null;
      }
    }

    // Map character index to word position
    return this._mapCharIndexToWordPosition(charIndex, characters, paragraphOffset);
  }

  /**
   * Maps a character index to paragraph/sentence/word position
   * @param {number} charIndex - Character index in the alignment data
   * @param {string[]} characters - Array of characters from alignment data
   * @param {number} paragraphOffset - Starting paragraph index
   * @returns {{paragraphIndex: number, sentenceIndex: number, wordIndex: number}|null}
   * @private
   */
  _mapCharIndexToWordPosition(charIndex, characters, paragraphOffset) {
    if (!this.parsedContent || !this.parsedContent.paragraphs) {
      return null;
    }

    // Build the text from characters up to charIndex to find position
    const textUpToChar = characters.slice(0, charIndex + 1).join('');

    let globalCharCount = 0;

    for (let pIdx = paragraphOffset; pIdx < this.parsedContent.paragraphs.length; pIdx++) {
      const paragraph = this.parsedContent.paragraphs[pIdx];

      for (let sIdx = 0; sIdx < paragraph.sentences.length; sIdx++) {
        const sentence = paragraph.sentences[sIdx];

        for (let wIdx = 0; wIdx < sentence.words.length; wIdx++) {
          const word = sentence.words[wIdx];
          const wordEnd = globalCharCount + word.text.length;

          // Check if charIndex falls within this word
          if (charIndex >= globalCharCount && charIndex < wordEnd) {
            return {
              paragraphIndex: pIdx,
              sentenceIndex: sIdx,
              wordIndex: wIdx
            };
          }

          // Add word length plus space
          globalCharCount = wordEnd + 1;
        }
      }

      // Add paragraph separator
      globalCharCount += 1;
    }

    return null;
  }

  _sentence(paragraphIndex, sentenceIndex) {
    const paragraph = this.parsedContent && this.parsedContent.paragraphs[paragraphIndex];
    return (paragraph && paragraph.sentences[sentenceIndex]) || null;
  }

  /**
   * Builds a range for characters [start, end) of a paragraph's text, or
   * null when the page text no longer matches what was parsed
   * @private
   */
  _range(paragraphIndex, start, end) {
    const paragraph = this.parsedContent.paragraphs[paragraphIndex];
    const stale = this.textIndexParagraph !== paragraphIndex ||
      !this.textIndex ||
      this.textIndex.positions.some(p => !p.node.isConnected);
    if (stale) {
      const range = paragraph.range || rangeForElement(paragraph.element);
      this.textIndex = buildTextIndex(range);
      this.textIndexParagraph = paragraphIndex;
    }
    if (paragraph.text !== undefined && this.textIndex.text !== paragraph.text) {
      return null;
    }
    return rangeFromIndex(this.textIndex, start, end);
  }

  /**
   * Scrolls the text of a range into view if it's not visible
   * @param {Range} range - Range to scroll into view
   * @private
   */
  _scrollIntoViewIfNeeded(range) {
    const container = range.startContainer;
    const element = container.nodeType === 1 ? container : container.parentElement;
    if (!element) return;

    const rect = element.getBoundingClientRect();
    const isVisible = (
      rect.top >= 0 &&
      rect.left >= 0 &&
      rect.bottom <= (window.innerHeight || document.documentElement.clientHeight) &&
      rect.right <= (window.innerWidth || document.documentElement.clientWidth)
    );

    if (!isVisible) {
      element.scrollIntoView({
        behavior: 'smooth',
        block: 'center'
      });
    }
  }

  /**
   * Gets the current highlight state
   * @returns {{paragraphIndex: number, sentenceIndex: number, wordIndex: number}}
   */
  getCurrentState() {
    return {
      paragraphIndex: this.currentParagraphIndex,
      sentenceIndex: this.currentSentenceIndex,
      wordIndex: this.currentWordIndex
    };
  }
}

// Export for use in other modules
export {
  HighlightManager,
  SENTENCE_HIGHLIGHT_NAME,
  WORD_HIGHLIGHT_NAME
};
