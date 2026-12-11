"use strict";

/*
 * Study recorder.
 *
 * Network contract (unchanged from the original recorder):
 *   POST attempts/accepted/  multipart: audio, stimulus_id, duration_seconds,
 *                            started_at_ms, ended_at_ms, mime_type
 *   POST attempts/retry/     JSON: stimulus_id, status, duration_seconds
 *   POST continue/ finish/ abort/
 *
 * UI additions are client-only: tone contour, microphone level meter,
 * visible time limit, keyboard shortcuts, stop confirmation, error recovery.
 * Nothing here changes what is recorded or uploaded.
 */
(function () {
  const root = document.querySelector("[data-recorder]");
  const configElement = document.getElementById("recorder-config");
  if (!root || !configElement) return;

  const MTR = window.MTR || {};
  const config = JSON.parse(configElement.textContent);

  const screens = Object.fromEntries(
    [...root.querySelectorAll("[data-screen]")].map((element) => [element.dataset.screen, element]),
  );
  const $ = (selector) => root.querySelector(selector);
  const elements = {
    stimulus: $("[data-stimulus]"),
    details: $("[data-details]"),
    index: $("[data-index]"),
    retryStimulus: $("[data-retry-stimulus]"),
    retryIndex: $("[data-retry-index]"),
    retryMessage: $("[data-retry-message]"),
    status: $("[data-status]"),
    startStatus: $("[data-start-status]"),
    targetStatus: $("[data-target-status]"),
    clock: $("[data-session-clock]"),
    stopTrigger: $("[data-stop-trigger]"),
    stopConfirm: $("[data-stop-confirm]"),
    level: $("[data-level]"),
    limit: $("[data-limit]"),
    limitBar: $("[data-limit-bar]"),
    limitLabel: $("[data-limit-label]"),
    recorded: $("[data-session-recorded]"),
    recordedLabel: $("[data-session-recorded-label]"),
  };
  const levelBars = elements.level ? [...elements.level.children] : [];

  let stream = null;
  let recorder = null;
  let chunks = [];
  let segmentStartedAt = null;
  let segmentTimer = null;
  let currentStimulus = config.stimulus;
  let currentIndex = config.stimulus_index;
  let continuedAfterTarget = config.continued_after_target;
  let progress = config.progress;
  let busy = false;
  let currentScreen = null;
  let recordedThisVisit = 0;
  let sessionEndedAt = null;
  const sessionStartedAt = Date.parse(config.started_at) || Date.now();
  const limitMs = config.max_duration_seconds * 1000;

  /* --------------------------------------------------------------- views */

  function showScreen(name) {
    currentScreen = name;
    root.dataset.currentScreen = name;
    if ((name === "finished" || name === "aborted") && !sessionEndedAt) {
      sessionEndedAt = Date.now();
      renderProgress();
    }
    for (const [screenName, element] of Object.entries(screens)) {
      element.hidden = screenName !== name;
    }
    const active = name === "recording" || name === "retry";
    elements.stopTrigger.hidden = !active;
    if (!active) hideStopConfirm();
    const focusTarget = screens[name] && screens[name].querySelector("[data-autofocus]");
    if (focusTarget) focusTarget.focus({ preventScroll: true });
  }

  function setStatus(element, message, { error = false } = {}) {
    if (!element) return;
    element.textContent = message || "";
    element.classList.toggle("is-error", Boolean(error));
  }

  function endpoint(suffix) {
    return `/recordings/sessions/${config.session_id}/${suffix}`;
  }

  function post(url, options) {
    return MTR.postJSON(url, options);
  }

  function percent(covered, total) {
    if (!total) return 0;
    return Math.min(1, Math.max(0, covered / total));
  }

  function sessionElapsedSeconds() {
    return Math.max(0, ((sessionEndedAt || Date.now()) - sessionStartedAt) / 1000);
  }

  function setMeter(key, covered, total, text) {
    const count = root.querySelector(`[data-progress-${key}-count]`);
    const bar = root.querySelector(`[data-progress-${key}-bar]`);
    const track = root.querySelector(`[data-progress-${key}-track]`);
    const meter = root.querySelector(`[data-meter="${key}"]`);
    if (!count || !bar) return;
    const fraction = percent(covered, total);
    count.textContent = text;
    bar.style.transform = `scaleX(${fraction})`;
    if (track) {
      track.setAttribute("aria-valuemax", String(Math.round(total) || 0));
      track.setAttribute("aria-valuenow", String(Math.round(Math.min(covered, total)) || 0));
      track.setAttribute("aria-valuetext", text);
    }
    if (meter) meter.classList.toggle("meter--complete", fraction >= 1);
  }

  function renderProgress() {
    const elapsed = sessionElapsedSeconds();
    const target = config.target_duration_seconds;
    elements.clock.textContent = MTR.formatClock(elapsed);
    setMeter(
      "session",
      elapsed,
      target,
      `${MTR.formatClock(Math.min(elapsed, target))} / ${MTR.formatClock(target)}`,
    );
    const number = (value) => Number(value || 0).toLocaleString();
    setMeter(
      "base",
      progress.base_covered,
      progress.base_total,
      `${number(progress.base_covered)} / ${number(progress.base_total)}`,
    );
    if (progress.show_tone_progress) {
      setMeter(
        "tone",
        progress.tone_covered,
        progress.tone_total,
        `${number(progress.tone_covered)} / ${number(progress.tone_total)}`,
      );
    }
  }

  function renderRecordedCount() {
    elements.recorded.textContent = recordedThisVisit.toLocaleString();
    elements.recordedLabel.textContent =
      recordedThisVisit === 1 ? "syllable recorded in this visit" : "syllables recorded in this visit";
  }

  function renderStimulus() {
    const text = currentStimulus ? currentStimulus.display_text : "";
    const tone = currentStimulus ? currentStimulus.target_tone : null;
    for (const element of [elements.stimulus, elements.retryStimulus]) {
      element.textContent = text;
      element.className = element.className.replace(/\btone-\d\b/g, "").trim();
      if (tone) element.classList.add(`tone-${tone}`);
    }
    elements.index.textContent = `Prompt ${currentIndex}`;
    elements.retryIndex.textContent = `Prompt ${currentIndex}`;

    elements.details.textContent = "";
    if (tone) {
      const chip = document.createElement("span");
      chip.className = `tone-chip tone-${tone}`;
      chip.innerHTML = MTR.contourSVG(tone);
      chip.append(`Tone ${tone} · ${MTR.TONE_NAMES[tone] || ""}`);
      elements.details.append(chip);
    }
    if (currentStimulus && currentStimulus.ipa_base) {
      const ipa = document.createElement("span");
      ipa.className = "rec-ipa";
      ipa.title = "Pronunciation in IPA";
      ipa.textContent = `/${currentStimulus.ipa_base}/`;
      elements.details.append(ipa);
    }
  }

  function setControlsDisabled(disabled) {
    for (const button of screens.recording.querySelectorAll("[data-action]")) {
      button.disabled = disabled;
    }
    elements.stopTrigger.disabled = disabled;
    if (!disabled && currentScreen === "recording" && document.activeElement === document.body) {
      screens.recording.querySelector('[data-action="next"]').focus({ preventScroll: true });
    }
  }

  function setRetryControlsDisabled(disabled) {
    for (const button of screens.retry.querySelectorAll("[data-action]")) {
      button.disabled = disabled;
    }
  }

  function showRetryScreen(message) {
    elements.retryMessage.textContent = message;
    setRetryControlsDisabled(false);
    elements.stopTrigger.disabled = false;
    busy = false;
    showScreen("retry");
  }

  function showStopConfirm() {
    elements.stopConfirm.hidden = false;
    elements.stopConfirm.querySelector('[data-action="abort-cancel"]').focus({ preventScroll: true });
  }

  function hideStopConfirm() {
    if (elements.stopConfirm) elements.stopConfirm.hidden = true;
  }

  /* ----------------------------------------------------------- live meter */

  let audioContext = null;
  let analyser = null;
  let sourceNode = null;
  let meterFrame = null;
  let lastMeterTick = 0;
  const levelHistory = new Array(levelBars.length).fill(0);
  const sampleBuffer = new Uint8Array(1024);

  function connectMeter() {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass || !stream || !levelBars.length) return;
    try {
      if (!audioContext) audioContext = new AudioContextClass();
      if (audioContext.state === "suspended") audioContext.resume();
      if (sourceNode) sourceNode.disconnect();
      sourceNode = audioContext.createMediaStreamSource(stream);
      analyser = audioContext.createAnalyser();
      analyser.fftSize = 1024;
      sourceNode.connect(analyser);
    } catch (error) {
      analyser = null;
    }
  }

  function meterLoop(now) {
    meterFrame = window.requestAnimationFrame(meterLoop);
    if (now - lastMeterTick < 55) return;
    lastMeterTick = now;

    if (segmentStartedAt) {
      const remaining = Math.max(0, limitMs - (Date.now() - segmentStartedAt));
      elements.limitLabel.textContent = `${Math.ceil(remaining / 1000)} s`;
      elements.limit.classList.toggle("is-late", remaining <= 2000);
    }

    if (!analyser) return;
    analyser.getByteTimeDomainData(sampleBuffer);
    let sum = 0;
    for (const value of sampleBuffer) {
      const centred = (value - 128) / 128;
      sum += centred * centred;
    }
    const rms = Math.sqrt(sum / sampleBuffer.length);
    const level = Math.min(1, Math.pow(rms * 5, 0.7));
    levelHistory.shift();
    levelHistory.push(level);
    levelBars.forEach((bar, index) => {
      bar.style.transform = `scaleY(${Math.max(0.12, levelHistory[index])})`;
    });
  }

  function startLiveFeedback() {
    connectMeter();
    if (elements.limitBar.getAnimations) {
      for (const animation of elements.limitBar.getAnimations()) animation.cancel();
    }
    if (elements.limitBar.animate) {
      elements.limitBar.animate([{ transform: "scaleX(1)" }, { transform: "scaleX(0)" }], {
        duration: limitMs,
        easing: "linear",
        fill: "forwards",
      });
    }
    elements.limit.classList.remove("is-late");
    if (meterFrame === null) meterFrame = window.requestAnimationFrame(meterLoop);
  }

  function stopLiveFeedback() {
    if (meterFrame !== null) window.cancelAnimationFrame(meterFrame);
    meterFrame = null;
    if (elements.limitBar.getAnimations) {
      for (const animation of elements.limitBar.getAnimations()) animation.pause();
    }
    levelHistory.fill(0);
    for (const bar of levelBars) bar.style.transform = "";
  }

  /* --------------------------------------------------------- microphone */

  function clearTimer() {
    if (segmentTimer !== null) {
      window.clearTimeout(segmentTimer);
      segmentTimer = null;
    }
  }

  function stopMicrophone() {
    stopLiveFeedback();
    if (sourceNode) {
      sourceNode.disconnect();
      sourceNode = null;
    }
    if (stream) {
      for (const track of stream.getTracks()) track.stop();
    }
    stream = null;
  }

  function supportedMimeType() {
    const options = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus", "audio/mp4"];
    return options.find((type) => MediaRecorder.isTypeSupported(type)) || "";
  }

  function extensionForMimeType(mimeType) {
    const mediaType = mimeType.split(";", 1)[0].trim().toLowerCase();
    const extensions = { "audio/webm": "webm", "audio/ogg": "ogg", "audio/mp4": "mp4" };
    const extension = extensions[mediaType];
    if (!extension) {
      throw new Error("This browser's recording format is not supported for upload.");
    }
    return extension;
  }

  async function ensureMicrophone() {
    if (stream && stream.active) return;
    if (!window.isSecureContext) {
      throw new Error("Microphone access requires HTTPS or localhost.");
    }
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
      throw new Error("This browser does not support microphone recording. Try a current version of Chrome, Firefox, Edge or Safari.");
    }
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (error) {
      throw new Error(MTR.microphoneErrorMessage(error));
    }
  }

  function discardRecorder() {
    clearTimer();
    if (recorder && recorder.state !== "inactive") {
      recorder.onstop = null;
      recorder.stop();
    }
    recorder = null;
    chunks = [];
  }

  async function startSegment() {
    await ensureMicrophone();
    chunks = [];
    const mimeType = supportedMimeType();
    recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
    recorder.ondataavailable = (event) => {
      if (event.data.size > 0) chunks.push(event.data);
    };
    recorder.start();
    segmentStartedAt = Date.now();
    segmentTimer = window.setTimeout(handleTimeout, limitMs);
    renderStimulus();
    setStatus(
      elements.status,
      continuedAfterTarget
        ? "Thank you for completing your session. You may stop the session at any time."
        : "",
    );
    const wasRecording = currentScreen === "recording";
    if (!wasRecording) showScreen("recording");
    setControlsDisabled(false);
    startLiveFeedback();
  }

  function stopAndCollect() {
    return new Promise((resolve, reject) => {
      if (!recorder || recorder.state === "inactive") {
        reject(new Error("Recorder is not active."));
        return;
      }
      const activeRecorder = recorder;
      activeRecorder.onerror = () => reject(new Error("The browser could not finish the recording."));
      activeRecorder.onstop = () => {
        const blob = new Blob(chunks, { type: activeRecorder.mimeType || chunks[0]?.type || "" });
        recorder = null;
        chunks = [];
        resolve(blob);
      };
      activeRecorder.stop();
    });
  }

  /* ------------------------------------------------------------- actions */

  async function acceptCurrent() {
    if (busy) return;
    busy = true;
    clearTimer();
    setControlsDisabled(true);
    hideStopConfirm();
    setStatus(elements.status, "Saving…");

    try {
      await new Promise((resolve) => window.setTimeout(resolve, config.post_click_buffer_ms));
      const endedAt = Date.now();
      const blob = await stopAndCollect();
      stopLiveFeedback();

      const form = new FormData();
      form.append("audio", blob, `prompt-${currentIndex}.${extensionForMimeType(blob.type)}`);
      form.append("stimulus_id", currentStimulus.stable_id);
      form.append("duration_seconds", String((endedAt - segmentStartedAt) / 1000));
      form.append("started_at_ms", String(segmentStartedAt));
      form.append("ended_at_ms", String(endedAt));
      form.append("mime_type", blob.type);

      const result = await post(endpoint("attempts/accepted/"), { body: form });
      progress = result.progress || progress;
      recordedThisVisit += 1;
      renderRecordedCount();
      renderProgress();

      if (result.session_done) {
        stopMicrophone();
        showScreen("finished");
        return;
      }

      currentStimulus = result.next_stimulus;
      currentIndex = result.next_index;
      renderStimulus();

      if (result.target_reached) {
        stopMicrophone();
        showScreen("target");
        return;
      }
      await startSegment();
      if (recordedThisVisit % 25 === 0) {
        setStatus(elements.status, `${recordedThisVisit} syllables recorded in this visit.`);
      }
    } catch (error) {
      // The attempt could not be saved; the server still expects this
      // stimulus, so start a fresh segment for it when possible.
      setStatus(elements.status, error.message, { error: true });
      try {
        if (!recorder) await startSegment();
        setStatus(elements.status, `${error.message} Say the syllable again, then press Next.`, {
          error: true,
        });
      } catch (restartError) {
        setStatus(elements.status, restartError.message, { error: true });
      }
      setControlsDisabled(false);
    } finally {
      busy = false;
    }
  }

  async function recordRetry(status, message) {
    if (busy) return;
    busy = true;
    clearTimer();
    setControlsDisabled(true);
    hideStopConfirm();
    const duration = segmentStartedAt ? Math.max(0, (Date.now() - segmentStartedAt) / 1000) : 0;
    discardRecorder();
    stopLiveFeedback();

    try {
      const result = await post(endpoint("attempts/retry/"), {
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          stimulus_id: currentStimulus.stable_id,
          status,
          duration_seconds: duration,
        }),
      });
      currentStimulus = result.next_stimulus;
      currentIndex = result.next_index;
      renderStimulus();
      showRetryScreen(message);
    } catch (error) {
      showRetryScreen(error.message);
    } finally {
      setRetryControlsDisabled(false);
      busy = false;
    }
  }

  function handleTimeout() {
    return recordRetry(
      "timed_out",
      `Time ran out: each syllable has ${config.max_duration_seconds} seconds. Press Try again and read it once more.`,
    );
  }

  async function stopSession() {
    if (busy) return;
    busy = true;
    discardRecorder();
    stopMicrophone();
    try {
      await post(endpoint("abort/"));
      showScreen("aborted");
    } catch (error) {
      hideStopConfirm();
      const statusElement = currentScreen === "retry" ? elements.retryMessage : elements.status;
      setStatus(statusElement, error.message, { error: true });
      busy = false;
      if (currentScreen === "recording") {
        // The segment was discarded above; record the syllable afresh.
        startSegment().catch((restartError) =>
          setStatus(elements.status, restartError.message, { error: true }),
        );
      }
    }
  }

  async function finishSession() {
    if (busy) return;
    busy = true;
    stopMicrophone();
    try {
      await post(endpoint("finish/"));
      showScreen("finished");
    } catch (error) {
      setStatus(elements.targetStatus, error.message, { error: true });
      busy = false;
    }
  }

  async function continueSession() {
    if (busy) return;
    busy = true;
    try {
      await post(endpoint("continue/"));
      continuedAfterTarget = true;
      await startSegment();
    } catch (error) {
      setStatus(elements.targetStatus, error.message, { error: true });
    } finally {
      busy = false;
    }
  }

  async function beginRecording(button, statusElement) {
    button.disabled = true;
    setStatus(statusElement, "Waiting for microphone access…");
    try {
      await startSegment();
      setStatus(statusElement, "");
    } catch (error) {
      setStatus(statusElement, error.message, { error: true });
    } finally {
      button.disabled = false;
    }
  }

  root.addEventListener("click", async (event) => {
    const button = event.target.closest("[data-action]");
    if (!button || button.disabled) return;
    const action = button.dataset.action;
    if (action === "begin") {
      await beginRecording(button, elements.startStatus);
    } else if (action === "try-again") {
      await beginRecording(button, elements.retryMessage);
    } else if (action === "next") {
      await acceptCurrent();
    } else if (action === "redo") {
      await recordRetry("speaker_rejected", "Attempt discarded. Press Try again and say the syllable once more.");
    } else if (action === "abort") {
      showStopConfirm();
    } else if (action === "abort-cancel") {
      hideStopConfirm();
      const next = screens[currentScreen]?.querySelector("[data-autofocus]");
      if (next) next.focus({ preventScroll: true });
    } else if (action === "abort-confirm") {
      await stopSession();
    } else if (action === "continue") {
      await continueSession();
    } else if (action === "finish") {
      await finishSession();
    }
  });

  if (MTR.onShortcut) {
    MTR.onShortcut((event) => {
      if (event.repeat || busy) return;
      const key = event.key;
      const isConfirm = key === "Enter" || key === " ";
      if (!elements.stopConfirm.hidden) {
        if (key === "Escape") {
          event.preventDefault();
          hideStopConfirm();
        }
        return;
      }
      if (currentScreen === "recording") {
        if ((isConfirm || key === "ArrowRight") && !MTR.focusIsInteractive()) {
          event.preventDefault();
          acceptCurrent();
        } else if (key === "r" || key === "R") {
          event.preventDefault();
          recordRetry("speaker_rejected", "Attempt discarded. Press Try again and say the syllable once more.");
        }
      } else if (currentScreen === "retry" && isConfirm && !MTR.focusIsInteractive()) {
        event.preventDefault();
        beginRecording(screens.retry.querySelector('[data-action="try-again"]'), elements.retryMessage);
      }
    });
  }

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && audioContext?.state === "suspended") {
      audioContext.resume();
    }
  });

  renderStimulus();
  renderProgress();
  renderRecordedCount();
  window.setInterval(renderProgress, 1000);
  showScreen(config.target_pending ? "target" : "start");
})();
