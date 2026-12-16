import { describe, it, expect, vi, beforeEach } from 'vitest';
import { JSDOM } from 'jsdom';
import fs from 'node:fs';
import path from 'node:path';

const popupHtml = fs.readFileSync(path.resolve(__dirname, '../../src/popup/popup.html'), 'utf8');

function setup(stored) {
  const dom = new JSDOM(popupHtml);
  global.document = dom.window.document;
  global.window = dom.window;
  global.chrome = {
    storage: { local: { get: vi.fn(async () => ({ ...stored })), set: vi.fn(async () => {}) } },
    runtime: {
      lastError: null,
      onMessage: { addListener: vi.fn() },
      sendMessage: vi.fn((message, callback) => {
        if (message.type === 'getVoices') {
          callback({ success: true, voices: [
            { voice_id: 'vA', name: 'Alpha', category: 'premade' },
            { voice_id: 'vB', name: 'Beta', category: 'premade' }
          ] });
        } else {
          callback({ success: true });
        }
      })
    }
  };
}

describe('PopupController saved voice', () => {
  beforeEach(() => vi.resetModules());

  it('reselects the saved voice when the popup reopens', async () => {
    setup({ apiKey: 'sk_test_key_12345678', selectedVoiceId: 'vB' });
    const { PopupController } = await import('../../src/popup/popup.js');

    await new PopupController().init();

    expect(document.getElementById('voice-select').value).toBe('vB');
    expect(document.getElementById('play-pause-btn').disabled).toBe(false);
  });
});
