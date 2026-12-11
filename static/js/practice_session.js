"use strict";

/*
 * Practice session.
 *
 * Network contract (unchanged):
 *   POST sentence-pinyin/   form: revealed_at_ms
 *   POST character-pinyin/  form: character_index, revealed_at_ms
 *   POST next (form submit) form: response_time_ms
 *
 * Client-only additions: tone-coloured pinyin, speech synthesis, a local
 * "record yourself" loop (never uploaded) and keyboard shortcuts.
 */
(function () {
  const practiceRoot = document.querySelector("[data-practice-session]");
  if (!practiceRoot) return;

  const MTR = window.MTR || {};
  const $ = (selector) => practiceRoot.querySelector(selector);

  const timer = $("[data-practice-timer]");
  const nextForm = $("[data-next-form]");
  const responseTimeInput = $("[data-response-time-ms]");
  const sentencePinyin = $("[data-sentence-pinyin]");
  const pinyinButton = $('[data-action="show-pinyin"]');
  const pinyinButtonLabel = $("[data-show-pinyin-label]");
  const status = $("[data-practice-status]");
  const startedAt = Date.parse(practiceRoot.dataset.attemptStartedAt || "") || Date.now();

  function elapsedMilliseconds() {
    return Math.max(0, Date.now() - startedAt);
  }

  // `quiet` messages are for screen readers only: sighted users already see
  // the change they describe.
  function setStatus(message, { error = false, quiet = false } = {}) {
    if (!status) return;
    status.textContent = message || "";
    status.classList.toggle("is-error", Boolean(error));
    status.classList.toggle("visually-hidden", Boolean(quiet) && !error);
  }

  function renderElapsed() {
    const elapsedSeconds = Math.floor(elapsedMilliseconds() / 1000);
    const minutes = String(Math.floor(elapsedSeconds / 60)).padStart(2, "0");
    const seconds = String(elapsedSeconds % 60).padStart(2, "0");
    timer.textContent = `${minutes}:${seconds}`;
  }

  function postHint(url, fields) {
    const body = new FormData();
    for (const [key, value] of Object.entries(fields)) body.append(key, String(value));
    return MTR.postJSON(url, { body });
  }

  /* --------------------------------------------------------- pinyin hints */

  function renderSlot(slot, source = slot.dataset.characterPinyin || "") {
    slot.dataset.pinyinSource = source;
    slot.setAttribute("data-pinyin-render", "");
    MTR.renderPinyin(slot);
  }

  for (const slot of practiceRoot.querySelectorAll(".practice-pinyin-slot.is-revealed")) {
    renderSlot(slot);
  }

  /* Keep punctuation on the same line as the character it belongs to, so a
     line never starts with a comma or ends with an opening quote. */
  const CLOSING_PUNCTUATION = /^[，。！？；：、）》」』】〉…—,.!?;:)\]"'”’]+$/;
  const OPENING_PUNCTUATION = /^[（《「『【〈(\["'“‘]+$/;

  function groupPunctuation() {
    const sentence = $("[data-character-prompt]");
    if (!sentence) return;
    const group = (first, second) => {
      let wrapper = first.parentElement;
      if (!wrapper.classList.contains("char-group")) {
        wrapper = document.createElement("span");
        wrapper.className = "char-group";
        first.before(wrapper);
        wrapper.append(first);
      }
      wrapper.append(second);
    };
    for (const char of Array.from(sentence.querySelectorAll(".char"))) {
      const glyph = char.querySelector("span.char-glyph");
      if (!glyph) continue;
      const text = glyph.textContent;
      const outer = char.parentElement.classList.contains("char-group") ? char.parentElement : char;
      if (CLOSING_PUNCTUATION.test(text) && outer.previousElementSibling) {
        const previous = outer.previousElementSibling;
        const first = previous.classList.contains("char-group") ? previous.lastElementChild : previous;
        group(first, char);
      } else if (OPENING_PUNCTUATION.test(text) && outer.nextElementSibling) {
        group(char, outer.nextElementSibling);
      }
    }
  }

  groupPunctuation();

  /* Sentence pinyin goes above the characters it belongs to. That needs one
     syllable per Chinese character; when a deck's pinyin does not line up
     (erhua, hand-written pinyin), it is shown as a line under the sentence. */
  const SYLLABLE = /^[a-zü:]+[0-5]?$/i;

  function showSentencePinyin() {
    if (!sentencePinyin) return;
    const full = (sentencePinyin.dataset.fullPinyin || "").trim();
    const syllables = full.split(/\s+/).filter((token) => SYLLABLE.test(token));
    const slots = Array.from(practiceRoot.querySelectorAll("[data-character-pinyin-slot]"));

    sentencePinyin.dataset.pinyinSource = full;
    sentencePinyin.setAttribute("data-pinyin-render", "");
    MTR.renderPinyin(sentencePinyin);

    const aligned = slots.length > 0 && syllables.length === slots.length;
    sentencePinyin.classList.toggle("visually-hidden", aligned);
    if (!aligned) return;
    slots.forEach((slot, index) => {
      renderSlot(slot, syllables[index]);
      slot.classList.add("is-revealed");
    });
  }

  if (pinyinButton && pinyinButton.disabled) showSentencePinyin();

  async function revealCharacter(button) {
    const index = button.dataset.characterIndex;
    const slot = practiceRoot.querySelector(`[data-character-pinyin-slot="${index}"]`);
    if (!slot || slot.classList.contains("is-revealed")) return;

    renderSlot(slot);
    slot.classList.add("is-revealed");
    const marked = slot.textContent;
    button.setAttribute("aria-label", `${button.textContent}, ${marked}`);
    setStatus(`${button.textContent}: ${marked}`, { quiet: true });

    try {
      await postHint(practiceRoot.dataset.characterPinyinUrl, {
        character_index: index,
        revealed_at_ms: Math.round(elapsedMilliseconds()),
      });
    } catch (error) {
      setStatus(`Could not save that hint: ${error.message}`, { error: true });
    }
  }

  async function revealSentence() {
    if (!pinyinButton || pinyinButton.disabled || !sentencePinyin) return;
    showSentencePinyin();
    pinyinButton.disabled = true;
    if (pinyinButtonLabel) pinyinButtonLabel.textContent = "Sentence pinyin shown";

    try {
      await postHint(practiceRoot.dataset.sentencePinyinUrl, {
        revealed_at_ms: Math.round(elapsedMilliseconds()),
      });
    } catch (error) {
      setStatus(`Could not save that hint: ${error.message}`, { error: true });
    }
  }

  practiceRoot.addEventListener("click", (event) => {
    const characterButton = event.target.closest("[data-character-index]");
    if (characterButton) {
      revealCharacter(characterButton);
      return;
    }
    if (event.target.closest('[data-action="show-pinyin"]')) {
      revealSentence();
    }
  });

  /* ------------------------------------------------- record yourself */

  const self = {
    button: $('[data-action="self-record"]'),
    label: $("[data-self-record-label]"),
    pill: $("[data-self-recording]"),
    time: $("[data-self-time]"),
    play: $('[data-action="self-play"]'),
    stream: null,
    recorder: null,
    chunks: [],
    url: null,
    audio: null,
    tick: null,
    limit: null,
    started: 0,
  };
  const SELF_LIMIT_MS = 30000;

  function releaseSelfStream() {
    if (self.stream) for (const track of self.stream.getTracks()) track.stop();
    self.stream = null;
    window.clearInterval(self.tick);
    window.clearTimeout(self.limit);
  }

  function microphoneError(error) {
    if (MTR.microphoneErrorMessage) return MTR.microphoneErrorMessage(error);
    return (error && error.message) || "The microphone could not be started.";
  }

  async function startSelfRecording() {
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
      setStatus("Recording needs a browser with microphone support over HTTPS.", { error: true });
      return;
    }
    stopPlayback();
    try {
      self.stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (error) {
      setStatus(microphoneError(error), { error: true });
      return;
    }
    self.chunks = [];
    self.recorder = new MediaRecorder(self.stream);
    self.recorder.ondataavailable = (event) => {
      if (event.data.size > 0) self.chunks.push(event.data);
    };
    self.recorder.onstop = () => {
      releaseSelfStream();
      if (self.url) URL.revokeObjectURL(self.url);
      const blob = new Blob(self.chunks, { type: self.recorder.mimeType || "" });
      self.url = blob.size ? URL.createObjectURL(blob) : null;
      self.recorder = null;
      self.pill.hidden = true;
      self.button.classList.remove("is-active");
      self.label.textContent = self.url ? "Record again" : "Record yourself";
      self.play.hidden = !self.url;
      if (self.url) setStatus("Recorded. Play it back and compare.");
    };
    self.recorder.start();
    self.started = Date.now();
    self.time.textContent = "0:00";
    self.tick = window.setInterval(() => {
      self.time.textContent = MTR.formatClock((Date.now() - self.started) / 1000);
    }, 250);
    self.limit = window.setTimeout(stopSelfRecording, SELF_LIMIT_MS);
    self.pill.hidden = false;
    self.play.hidden = true;
    self.button.classList.add("is-active");
    self.label.textContent = "Stop recording";
    setStatus("");
  }

  function stopSelfRecording() {
    if (self.recorder && self.recorder.state === "recording") self.recorder.stop();
  }

  function stopPlayback() {
    if (self.audio) {
      self.audio.pause();
      self.audio = null;
    }
  }

  function togglePlayback() {
    if (!self.url) return;
    if (self.audio) {
      stopPlayback();
      return;
    }
    if (MTR.speech) MTR.speech.cancel();
    self.audio = new Audio(self.url);
    self.audio.addEventListener("ended", () => {
      self.audio = null;
    });
    self.audio.play().catch(() => setStatus("Playback was blocked by the browser.", { error: true }));
  }

  if (self.button) {
    self.button.addEventListener("click", () => {
      if (self.recorder) stopSelfRecording();
      else startSelfRecording();
    });
    self.play.addEventListener("click", togglePlayback);
  }

  window.addEventListener("pagehide", () => {
    stopSelfRecording();
    releaseSelfStream();
    if (MTR.speech) MTR.speech.cancel();
  });

  /* ------------------------------------------------------------------ next */

  if (timer) {
    renderElapsed();
    window.setInterval(renderElapsed, 1000);
  }

  if (nextForm && responseTimeInput) {
    nextForm.addEventListener("submit", (event) => {
      responseTimeInput.value = String(Math.round(elapsedMilliseconds()));
      const submit = nextForm.querySelector('[type="submit"]');
      if (submit.dataset.submitting) {
        event.preventDefault();
        return;
      }
      submit.dataset.submitting = "true";
      stopSelfRecording();
      if (MTR.speech) MTR.speech.cancel();
    });
  }

  /* ------------------------------------------------------------- shortcuts */

  if (MTR.onShortcut && nextForm) {
    MTR.onShortcut((event) => {
      if (event.repeat) return;
      const key = event.key.toLowerCase();
      if (key === "enter" && !MTR.focusIsInteractive()) {
        event.preventDefault();
        if (nextForm.requestSubmit) nextForm.requestSubmit();
        else nextForm.submit();
      } else if (key === "p") {
        event.preventDefault();
        revealSentence();
      } else if (key === "l") {
        const listen = practiceRoot.querySelector('[data-speak-from]:not([hidden])');
        if (listen) {
          event.preventDefault();
          listen.click();
        }
      } else if (key === "r" && self.button) {
        event.preventDefault();
        self.button.click();
      }
    });
  }
})();
