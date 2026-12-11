"use strict";

/*
 * Account page: the voice picker.
 *
 * The list is built here rather than on the server because only the browser
 * knows which voices this device has. Ranking and the saved choice live in
 * ui.js (MTR.speech); this file only draws the list and reacts to clicks.
 */
(function () {
  const picker = document.querySelector("[data-voice-picker]");
  const MTR = window.MTR;
  if (!picker || !MTR || !MTR.speech) return;

  const status = picker.querySelector("[data-voice-status]");
  const list = picker.querySelector("[data-voice-list]");
  const more = picker.querySelector("[data-voice-more]");
  const moreSummary = picker.querySelector("[data-voice-more-summary]");
  const moreList = picker.querySelector("[data-voice-more-list]");
  const help = document.querySelector("[data-voice-help]");

  const SAMPLE = "你好，我们一起练习中文发音。";
  const TIER_LABEL = {
    natural: "Natural",
    good: "Good",
    basic: "Basic",
    robotic: "Robotic",
  };

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function row({ value, label, meta, tier, checked, previewName }) {
    const item = element("div", "voice-row");
    const choice = element("label", "voice-choice");
    const input = document.createElement("input");
    input.type = "radio";
    input.name = "voice";
    input.value = value;
    input.checked = checked;
    const text = element("span", "voice-text");
    text.append(element("span", "voice-name", label));
    if (meta) text.append(element("span", "voice-meta", meta));
    choice.append(input, text);
    item.append(choice);
    if (tier) item.append(element("span", `badge voice-tier voice-tier--${tier}`, TIER_LABEL[tier]));
    if (previewName !== undefined) {
      const preview = element("button", "icon-btn");
      preview.type = "button";
      preview.dataset.speak = SAMPLE;
      preview.dataset.rate = "0.9";
      if (previewName) preview.dataset.voice = previewName;
      preview.setAttribute("aria-label", `Hear ${label}`);
      preview.innerHTML =
        '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" ' +
        'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">' +
        '<path d="M11 5 6 9H2v6h4l5 4V5z"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/>' +
        '<path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>';
      item.append(preview);
    }
    return item;
  }

  function voiceRow(entry, chosen) {
    return row({
      value: entry.name,
      label: entry.label,
      meta: entry.online ? `${entry.region}, online` : entry.region,
      tier: entry.tier,
      checked: chosen === entry.name,
      previewName: entry.name,
    });
  }

  function render() {
    const voices = MTR.speech.list();
    const chosen = MTR.speech.chosenName();
    list.textContent = "";
    moreList.textContent = "";

    if (!voices.length) {
      status.textContent = MTR.speech.supported
        ? "This browser has no Mandarin voice, so Listen buttons stay hidden. The guide below shows how to add one."
        : "This browser cannot speak text aloud.";
      status.hidden = false;
      more.hidden = true;
      if (help) help.open = true;
      return;
    }

    const best = voices[0];
    list.append(
      row({
        value: "",
        label: "Automatic",
        meta: `Uses the best voice on this device, now ${best.label}`,
        checked: chosen === null,
        previewName: best.name,
      }),
    );
    const usable = voices.filter((entry) => entry.tier !== "robotic");
    const robotic = voices.filter((entry) => entry.tier === "robotic");
    // With nothing better installed, the robotic voices are the list.
    for (const entry of usable.length ? usable : robotic) list.append(voiceRow(entry, chosen));

    const hidden = usable.length ? robotic : [];
    more.hidden = hidden.length === 0;
    moreSummary.textContent = `${hidden.length} robotic voice${hidden.length === 1 ? "" : "s"} on this device`;
    for (const entry of hidden) moreList.append(voiceRow(entry, chosen));
    if (hidden.some((entry) => entry.name === chosen)) more.open = true;

    const natural = best.tier === "natural" || best.tier === "good";
    status.textContent = natural
      ? ""
      : "This device only has basic voices. A natural one is free to add: see the guide below.";
    status.hidden = natural;
    if (help && !natural) help.open = true;
  }

  picker.addEventListener("change", (event) => {
    const input = event.target.closest('input[name="voice"]');
    if (!input) return;
    const value = input.value;
    MTR.speech.choose(value || null);
    // choose() redraws the list; put keyboard focus back on the same option.
    const again = Array.from(picker.querySelectorAll('input[name="voice"]')).find(
      (candidate) => candidate.value === value,
    );
    if (again) again.focus();
    MTR.speech.speak(SAMPLE, { rate: 0.9 });
  });

  document.addEventListener("mtr:voices", render);
  MTR.speech.ready.then(render);
})();
