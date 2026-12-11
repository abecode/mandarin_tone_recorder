"use strict";

/*
 * Shared, framework-free helpers used by every page.
 *
 * - Pinyin: numbered pinyin from the backend ("wo3") rendered as tone marks
 *   ("wǒ") with tone colours, or kept as numbers (user preference).
 * - Contours: Chao tone-letter shapes as inline SVG.
 * - Speech: browser speech synthesis with a Mandarin voice, when the device
 *   has one. Nothing is sent to this site's server.
 * - Shortcuts: single-key shortcuts that ignore form fields and modifiers.
 */
(function () {
  document.documentElement.classList.add("has-js");

  const MTR = (window.MTR = window.MTR || {});

  /* ------------------------------------------------------------- network */

  MTR.csrfToken = function csrfToken() {
    const match = document.cookie.match(/(?:^|; )csrftoken=([^;]+)/);
    return match ? decodeURIComponent(match[1]) : "";
  };

  /**
   * POST and return parsed JSON. The participant/login decorators answer an
   * expired session with a redirect to an HTML page, which fetch follows
   * silently; treat that as an expired session instead of "success".
   */
  MTR.postJSON = async function postJSON(url, { body, headers } = {}) {
    let response;
    try {
      response = await fetch(url, {
        method: "POST",
        credentials: "same-origin",
        headers: { "X-CSRFToken": MTR.csrfToken(), ...(headers || {}) },
        body,
      });
    } catch (networkError) {
      throw new Error("Could not reach the server. Check your connection and try again.");
    }
    const isJSON = (response.headers.get("content-type") || "").includes("application/json");
    if (response.redirected || !isJSON) {
      if (response.status === 403) {
        throw new Error("This page is out of date. Reload it and try again.");
      }
      if (response.redirected || response.ok) {
        throw new Error("Your session has expired. Reload the page to continue.");
      }
      throw new Error(`The server could not handle that request (status ${response.status}).`);
    }
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || payload.ok === false) {
      throw new Error(payload.error || `Request failed with status ${response.status}.`);
    }
    return payload;
  };

  /* -------------------------------------------------------------- pinyin */

  const MARKS = {
    a: "āáǎà",
    e: "ēéěè",
    i: "īíǐì",
    o: "ōóǒò",
    u: "ūúǔù",
    ü: "ǖǘǚǜ",
  };
  const SYLLABLE = /^([a-zü]+|[a-z]*(?:u:|v)[a-z]*)([0-5])$/i;

  /** Return the tone (1-5) of a numbered pinyin token, or null. */
  MTR.toneOf = function toneOf(token) {
    const match = SYLLABLE.exec(token);
    if (!match || token.length > 8) return null;
    const tone = Number(match[2]);
    return tone === 0 ? 5 : tone;
  };

  /** "lv4" -> "lǜ", "hao3" -> "hǎo", "de5" -> "de". Non-syllables pass through. */
  MTR.toMarked = function toMarked(token) {
    const match = SYLLABLE.exec(token);
    if (!match || token.length > 8) return token;
    const base = match[1].replace(/u:|v/g, "ü").replace(/U:|V/g, "Ü");
    const tone = Number(match[2]);
    if (tone === 0 || tone === 5) return base;

    const lower = base.toLowerCase();
    let index = lower.indexOf("a");
    if (index < 0) index = lower.indexOf("e");
    if (index < 0) index = lower.indexOf("ou");
    if (index < 0) {
      for (let i = lower.length - 1; i >= 0; i -= 1) {
        if ("iouü".includes(lower[i])) {
          index = i;
          break;
        }
      }
    }
    if (index < 0) return base;
    const vowel = lower[index];
    const marked = MARKS[vowel][tone - 1];
    const glyph = base[index] === vowel ? marked : marked.toUpperCase();
    return base.slice(0, index) + glyph + base.slice(index + 1);
  };

  const STYLE_KEY = "mtr.pinyinStyle";

  MTR.pinyinStyle = function pinyinStyle() {
    try {
      return localStorage.getItem(STYLE_KEY) === "numbers" ? "numbers" : "marks";
    } catch (error) {
      return "marks";
    }
  };

  /**
   * Render an element whose text is numbered pinyin into tone-coloured
   * syllables. The original text is kept in data-pinyin-source so the
   * element can be re-rendered when the style preference changes.
   */
  MTR.renderPinyin = function renderPinyin(element, style = MTR.pinyinStyle()) {
    if (!element) return;
    if (element.dataset.pinyinSource === undefined) {
      element.dataset.pinyinSource = element.textContent.trim().replace(/\s+/g, " ");
    }
    const source = element.dataset.pinyinSource;
    element.textContent = "";
    if (!source) return;
    element.setAttribute("lang", "zh-Latn-pinyin");
    for (const part of source.split(/(\s+)/)) {
      if (!part) continue;
      const tone = MTR.toneOf(part);
      if (tone === null) {
        element.append(document.createTextNode(part));
        continue;
      }
      const span = document.createElement("span");
      span.className = `py tone-${tone}`;
      span.textContent = style === "numbers" ? part : MTR.toMarked(part);
      element.append(span);
    }
  };

  MTR.renderAllPinyin = function renderAllPinyin(root = document) {
    for (const element of root.querySelectorAll("[data-pinyin-render]")) {
      MTR.renderPinyin(element);
    }
  };

  function syncStyleToggles() {
    const style = MTR.pinyinStyle();
    for (const button of document.querySelectorAll("[data-pinyin-style]")) {
      button.setAttribute("aria-pressed", String(button.dataset.pinyinStyle === style));
    }
  }

  document.addEventListener("click", (event) => {
    const button = event.target.closest("[data-pinyin-style]");
    if (!button) return;
    try {
      localStorage.setItem(STYLE_KEY, button.dataset.pinyinStyle);
    } catch (error) {
      /* Private mode: preference lasts for this page only. */
    }
    syncStyleToggles();
    MTR.renderAllPinyin();
    document.dispatchEvent(new CustomEvent("mtr:pinyin-style"));
  });

  /* ------------------------------------------------------------ contours */

  const CONTOURS = {
    1: "M6 6H42",
    2: "M6 20C20 19 32 14 42 6",
    3: "M6 23C16 28 28 33 42 34",
    4: "M6 6C18 10 32 22 42 34",
    5: "M21 27H27",
  };

  MTR.TONE_NAMES = {
    1: "high and level",
    2: "rising",
    3: "low falling",
    4: "falling",
    5: "neutral",
  };

  MTR.contourSVG = function contourSVG(tone) {
    const path = CONTOURS[tone] || CONTOURS[5];
    return (
      '<svg class="contour" viewBox="0 0 48 40" aria-hidden="true" focusable="false">' +
      '<path class="contour-guide" d="M2 6H46M2 34H46"/>' +
      `<path class="contour-line" d="${path}"/></svg>`
    );
  };

  /** Prepare contour lines for a stroke-draw animation. */
  MTR.primeContour = function primeContour(line) {
    if (!line || typeof line.getTotalLength !== "function") return;
    const total = line.getTotalLength();
    if (!total) return;
    const length = Math.ceil(total) + 1;
    line.style.setProperty("--len", String(length));
    line.style.strokeDasharray = String(length);
  };

  MTR.drawContour = function drawContour(line) {
    if (!line) return;
    MTR.primeContour(line);
    line.classList.remove("is-drawing");
    // Restart the keyframe animation on repeat taps.
    void line.getBoundingClientRect();
    line.classList.add("is-drawing");
  };

  /* --------------------------------------------------------- preferences */

  /*
   * Preferences live in this browser only (localStorage): the voice list is
   * different on every device, so a per-device choice is the honest one.
   * prefs.js applies theme and character style before first paint; this
   * keeps the controls and the page in step when they change.
   */
  const root = document.documentElement;

  MTR.pref = {
    get(key) {
      try {
        return localStorage.getItem(key);
      } catch (error) {
        return null;
      }
    },
    set(key, value) {
      try {
        if (value === null || value === undefined || value === "") localStorage.removeItem(key);
        else localStorage.setItem(key, value);
      } catch (error) {
        /* Private mode: the choice lasts for this page only. */
      }
    },
  };

  const APPLY_PREF = {
    "mtr.theme": (value) => {
      if (value === "light" || value === "dark") root.dataset.theme = value;
      else delete root.dataset.theme;
    },
    "mtr.hanziStyle": (value) => {
      if (value === "sans") root.dataset.hanzi = "sans";
      else delete root.dataset.hanzi;
    },
  };

  function syncPrefControls() {
    for (const group of document.querySelectorAll("[data-pref]")) {
      const current = MTR.pref.get(group.dataset.pref) || group.dataset.default || "";
      for (const button of group.querySelectorAll("[data-value]")) {
        button.setAttribute("aria-pressed", String(button.dataset.value === current));
      }
    }
  }

  document.addEventListener("click", (event) => {
    const button = event.target.closest("[data-pref] [data-value]");
    if (!button) return;
    const group = button.closest("[data-pref]");
    const key = group.dataset.pref;
    const value = button.dataset.value;
    MTR.pref.set(key, value === group.dataset.default ? null : value);
    if (APPLY_PREF[key]) APPLY_PREF[key](value);
    syncPrefControls();
    document.dispatchEvent(new CustomEvent("mtr:pref", { detail: { key, value } }));
  });

  /* -------------------------------------------------------------- speech */

  /*
   * Speech uses the browser's own voices, and those differ a lot in quality.
   * The tiers follow the curated voice lists of the Readium Speech project
   * (github.com/readium/speech): neural voices first, then the ordinary
   * system voices, with Apple's "Eloquence" set and eSpeak last because they
   * sound robotic. Regional accents and other Chinese languages are left
   * out entirely: they would model the wrong tones.
   */
  const VOICE_KEY = "mtr.voice";
  const SPEED_KEY = "mtr.speechSpeed";
  const VOICE_TIER = { natural: 3, good: 2, basic: 1, robotic: 0 };
  const ROBOTIC_VOICE = /^(Eddy|Flo|Grandma|Grandpa|Reed|Rocko|Sandy|Shelley)\b|eloquence|espeak/i;
  const NATURAL_VOICE = /\(Natural\)|\(Premium\)|\.premium\.|\bSiri\b/i;
  const GOOD_VOICE = /^Google |\(Enhanced\)|\.enhanced\.|-network\b|^Android /i;
  const OTHER_CHINESE = /-(HK|MO)\b|yue|wuu|nan\b|hak/i;
  const REGIONAL_ACCENT =
    /liaoning|shaanxi|sichuan|shandong|henan|Northeastern|Zhongyuan|\b(Dongmei|Panpan|Haohao|Xiaobei|Xiaoni)\b/i;
  // Order within a tier: the voices people rate best come first.
  // Android's own voices carry engine codes instead of names.
  const ON_ANDROID = /Android/i.test(navigator.userAgent);
  const ANDROID_VOICE = /(?:cmn|zh)[-_](?:CN|TW)-x-([a-z]{3})-(?:network|local)/i;
  const ANDROID_VOICE_LABELS = {
    ccc: "Google voice 1 (female)",
    ssa: "Google voice 2 (female)",
    ccd: "Google voice 3 (male)",
    cce: "Google voice 4 (male)",
    ctc: "Google voice 1 (female)",
    ctd: "Google voice 2 (male)",
    cte: "Google voice 3 (male)",
  };
  const PREFERRED_VOICES = [
    "Xiaoxiao", "Yunxi", "Xiaoyi", "Yunjian", "Yunyang", "Yunxia",
    "Lili", "Yue", "Lilian", "Han",
    "HsiaoChen", "HsiaoYu", "YunJhe", "Meijia",
    "Google", "Tingting",
  ];

  function describeVoice(voice) {
    const identity = `${voice.name} ${voice.voiceURI || ""}`;
    let tier = "basic";
    if (ROBOTIC_VOICE.test(identity)) tier = "robotic";
    else if (NATURAL_VOICE.test(identity)) tier = "natural";
    else if (GOOD_VOICE.test(identity)) tier = "good";
    let label =
      voice.name
        .replace(/^Microsoft\s+/, "")
        .replace(/\s+Online\b.*$/, "")
        .replace(/\s+-\s+.*$/, "")
        .replace(/\s*[（(].*$/, "")
        .trim() || voice.name;
    const android = identity.match(ANDROID_VOICE);
    if (android) {
      const code = android[1].toLowerCase();
      label = ANDROID_VOICE_LABELS[code] || `Google voice ${code}`;
    } else if (ON_ANDROID && tier === "basic") {
      // Chrome on Android lists languages, not voices: the entry stands for
      // the phone's own speech engine, which is Google's on most devices.
      tier = "good";
      label = "Android voice";
    }
    const rank = PREFERRED_VOICES.findIndex((name) => label.startsWith(name));
    return {
      voice,
      name: voice.name,
      label,
      tier,
      region: /TW|Hant/i.test(voice.lang) ? "Taiwan" : "Mainland",
      online: voice.localService === false,
      rank: rank === -1 ? PREFERRED_VOICES.length : rank,
    };
  }

  function mandarinVoices() {
    if (!("speechSynthesis" in window)) return [];
    return window.speechSynthesis
      .getVoices()
      .filter((voice) => {
        const lang = voice.lang.replace(/_/g, "-");
        return (
          /^(zh|cmn)/i.test(lang) &&
          !OTHER_CHINESE.test(lang) &&
          !REGIONAL_ACCENT.test(`${voice.name} ${lang}`)
        );
      })
      .map(describeVoice)
      .sort(
        (a, b) =>
          VOICE_TIER[b.tier] - VOICE_TIER[a.tier] ||
          (a.region === b.region ? 0 : a.region === "Mainland" ? -1 : 1) ||
          a.rank - b.rank ||
          a.label.localeCompare(b.label),
      );
  }

  let voices = [];
  let currentVoice = null;

  function refreshVoices() {
    voices = mandarinVoices();
    const wanted = MTR.pref.get(VOICE_KEY);
    currentVoice = voices.find((entry) => entry.name === wanted) || voices[0] || null;
    document.dispatchEvent(new CustomEvent("mtr:voices"));
    return currentVoice;
  }

  const speechSupported =
    "speechSynthesis" in window && typeof SpeechSynthesisUtterance !== "undefined";

  const voiceReady = new Promise((resolve) => {
    if (!speechSupported) {
      resolve(null);
      return;
    }
    // Some browsers deliver voices in batches; online voices can arrive last.
    window.speechSynthesis.addEventListener("voiceschanged", () => {
      if (refreshVoices()) resolve(currentVoice);
    });
    if (refreshVoices()) {
      resolve(currentVoice);
      return;
    }
    window.setTimeout(() => resolve(refreshVoices()), 2500);
  });

  let activeSpeaker = null;

  MTR.speech = {
    ready: voiceReady,
    supported: speechSupported,
    /** Mandarin voices on this device, best first. */
    list() {
      return voices.slice();
    },
    /** The voice in use: the saved choice if it still exists, else the best. */
    current() {
      return currentVoice;
    },
    /** The saved voice name, or null when the choice is automatic. */
    chosenName() {
      const wanted = MTR.pref.get(VOICE_KEY);
      return voices.some((entry) => entry.name === wanted) ? wanted : null;
    },
    choose(name) {
      MTR.pref.set(VOICE_KEY, name || null);
      refreshVoices();
    },
    /** Multiplier applied on top of each button's own rate. */
    speed() {
      const speed = Number(MTR.pref.get(SPEED_KEY));
      return speed >= 0.5 && speed <= 1.5 ? speed : 1;
    },
    cancel() {
      if ("speechSynthesis" in window) window.speechSynthesis.cancel();
      if (activeSpeaker) activeSpeaker.classList.remove("is-speaking");
      activeSpeaker = null;
    },
    async speak(text, { rate = 0.9, source = null, voiceName = null } = {}) {
      await voiceReady;
      const entry = (voiceName && voices.find((item) => item.name === voiceName)) || currentVoice;
      if (!entry || !text) return false;
      MTR.speech.cancel();
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.voice = entry.voice;
      utterance.lang = entry.voice.lang.replace(/_/g, "-");
      utterance.rate = Math.min(1.5, Math.max(0.4, rate * MTR.speech.speed()));
      if (source) {
        activeSpeaker = source;
        source.classList.add("is-speaking");
        const clear = () => {
          source.classList.remove("is-speaking");
          if (activeSpeaker === source) activeSpeaker = null;
        };
        utterance.onend = clear;
        utterance.onerror = clear;
      }
      window.speechSynthesis.speak(utterance);
      return true;
    },
  };

  function speakTextFor(button) {
    if (button.dataset.speak) return button.dataset.speak;
    const target = button.dataset.speakFrom && document.querySelector(button.dataset.speakFrom);
    if (!target) return "";
    return target.dataset.speakText || target.getAttribute("aria-label") || target.textContent;
  }

  function syncVoiceAvailability() {
    const available = Boolean(currentVoice);
    for (const element of document.querySelectorAll("[data-needs-voice]")) {
      element.hidden = !available;
    }
    for (const element of document.querySelectorAll("[data-no-voice]")) {
      element.hidden = available;
    }
    document.documentElement.classList.toggle("has-voice", available);
  }

  // Wait for the first answer before saying "no voice", then keep listening:
  // online voices can turn up seconds after the page has loaded.
  voiceReady.then(() => {
    syncVoiceAvailability();
    document.addEventListener("mtr:voices", syncVoiceAvailability);
  });

  document.addEventListener("click", (event) => {
    const button = event.target.closest("[data-speak], [data-speak-from]");
    if (!button) return;
    const rate = Number(button.dataset.rate || 0.9);
    MTR.speech.speak(speakTextFor(button).trim(), {
      rate,
      source: button,
      voiceName: button.dataset.voice || null,
    });
  });

  /* Home: tone tiles draw their contour and speak, if a voice exists. */
  document.addEventListener("click", (event) => {
    const tile = event.target.closest("[data-tone-demo]");
    if (!tile) return;
    MTR.drawContour(tile.querySelector(".contour-line"));
    tile.classList.add("is-playing");
    window.setTimeout(() => tile.classList.remove("is-playing"), 700);
  });

  /* ----------------------------------------------------------- shortcuts */

  /**
   * Register a single-key shortcut handler. Ignores typing in form fields
   * and any key combined with Ctrl/Cmd/Alt so browser shortcuts still work.
   */
  MTR.onShortcut = function onShortcut(handler) {
    document.addEventListener("keydown", (event) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.isComposing) return;
      const target = event.target;
      if (
        target instanceof Element &&
        target.closest('input, textarea, select, [contenteditable="true"]')
      ) {
        return;
      }
      handler(event);
    });
  };

  /** True when Enter/Space on the focused element already means something. */
  MTR.focusIsInteractive = function focusIsInteractive() {
    const active = document.activeElement;
    return Boolean(
      active && active !== document.body && active.closest("button, a, summary, [role='button']"),
    );
  };

  /** Turn a getUserMedia error into a message that says how to recover. */
  MTR.microphoneErrorMessage = function microphoneErrorMessage(error) {
    switch (error && error.name) {
      case "NotAllowedError":
      case "SecurityError":
        return "Microphone access is blocked. Allow it from the icon in your browser's address bar, then try again.";
      case "NotFoundError":
      case "OverconstrainedError":
        return "No microphone was found. Connect one, then try again.";
      case "NotReadableError":
      case "AbortError":
        return "Your microphone is busy in another app. Close that app, then try again.";
      default:
        return (error && error.message) || "The microphone could not be started.";
    }
  };

  MTR.formatClock = function formatClock(totalSeconds) {
    const bounded = Math.max(0, Math.floor(totalSeconds));
    const minutes = Math.floor(bounded / 60);
    const seconds = String(bounded % 60).padStart(2, "0");
    return `${minutes}:${seconds}`;
  };

  /* ---------------------------------------------------------------- init */

  function init() {
    syncStyleToggles();
    syncPrefControls();
    MTR.renderAllPinyin();
    for (const line of document.querySelectorAll("[data-prime-contours] .contour-line")) {
      MTR.primeContour(line);
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
