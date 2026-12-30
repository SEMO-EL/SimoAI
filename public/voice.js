import { coreMarkup } from "./core.js";
const catalogResponse = await fetch("/voice-catalog.json");
if (!catalogResponse.ok) throw new Error("Could not load the voice catalog.");
export const voiceCatalog = await catalogResponse.json();

export function normalizeVoiceProfiles(value) {
  const profiles = Array.isArray(value) ? value : voiceCatalog.profiles;
  const seen = new Set();
  const valid = profiles.filter((profile) => {
    if (!profile || typeof profile.id !== "string" || !/^[a-z0-9-]{1,60}$/.test(profile.id) || seen.has(profile.id)) return false;
    seen.add(profile.id); return true;
  }).map((profile) => {
    const language = profile.language === "french" ? "french" : "english";
    return {
      id: profile.id, name: String(profile.name || "Character").slice(0, 40),
      description: String(profile.description || "Your custom character").slice(0, 80),
      language, voice: voiceCatalog.voices.some((v) => v.id === profile.voice && v.language === language) ? profile.voice : language === "french" ? "ff_siwis" : "af_heart",
      model: voiceCatalog.models.some((m) => m.id === profile.model) ? profile.model : "qwen3:8b",
      webMode: ["off", "auto", "always"].includes(profile.webMode) ? profile.webMode : "auto",
      color: /^#[a-f0-9]{6}$/i.test(profile.color) ? profile.color : "#527a62",
      personality: String(profile.personality || "Be friendly and helpful.").slice(0, 1000)
    };
  });
  return valid.length ? valid : voiceCatalog.profiles.map((profile) => ({ ...profile, webMode: "auto" }));
}

export function createVoiceController({ getContext, getProfiles, saveProfiles, getSelectedProfile, onUser, onAssistant, onEnd, openDesktop, configureDesktop }) {
  const ids = ["voiceDialog", "voiceClose", "voiceLanguage", "voiceSpeaker", "voiceVisual", "voiceState", "voiceHint", "voiceUserCaption", "voiceAnswerCaption", "voiceError", "voiceStart", "voiceMute", "voiceInterrupt", "voiceFootnote", "voiceProfiles", "voiceProfileEditor", "voiceProfileName", "voiceProfilePersonality", "voiceChatModel", "voiceAddProfile", "voiceModelLabel", "voiceTitle", "voiceWebMode", "voicePopout", "openCompanion", "companionCharacter", "companionSettings", "companionCompact"];
  const ui = Object.fromEntries(ids.map((id) => [id, document.getElementById(id)]));
  ui.voiceVisual.innerHTML = coreMarkup("voice-core") + '<div class="voice-bars" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i></div>';
  const anchor = document.createComment("voice dialog home"); ui.voiceDialog.before(anchor);
  let companion;
  let companionFontData;
  let socket, stream, context, capture, input;
  let active = false, ready = false, muted = false, speaking = false;
  let sessionGeneration = 0;
  let speechFrames = 0, silentFrames = 0;
  let noiseFloor = .005, replyExpected = false, acceptAudio = false;
  const microphoneLeadIn = [];
  let nextAudio = 0, audioPending = new Uint8Array(), audioDone = true;
  let replyText = "", replyTurn, lastSavedTurn;
  let replySources = [];
  let sessionProfile;
  const sources = new Set();
  let settings = {};
  try { settings = JSON.parse(localStorage.getItem("simoai-voice-settings") || "{}"); } catch {}
  let selectedId = getSelectedProfile() || settings.profileId || (settings.language === "french" ? "elise" : "nora");
  ui.voiceChatModel.replaceChildren(...voiceCatalog.models.map((model) => new Option(model.name, model.id)));
  showProfile();

  function selectedProfile() { return getProfiles().find((profile) => profile.id === selectedId) || getProfiles()[0]; }
  function renderProfiles() {
    ui.companionCharacter.replaceChildren(...getProfiles().map((profile) => new Option(profile.name, profile.id)));
    ui.companionCharacter.value = selectedId; ui.companionCharacter.disabled = active;
    ui.voiceProfiles.replaceChildren(...getProfiles().map((profile) => {
      const button = document.createElement("button"); button.type = "button"; button.className = "character-card";
      button.dataset.profile = profile.id; button.setAttribute("aria-pressed", String(profile.id === selectedId)); button.disabled = active;
      const avatar = document.createElement("span"); avatar.className = "character-avatar"; avatar.setAttribute("aria-hidden", "true");
      avatar.style.setProperty("--character-color", profile.color); avatar.textContent = profile.name.charAt(0).toUpperCase();
      const text = document.createElement("span");
      const name = document.createElement("strong"); name.textContent = profile.name;
      const description = document.createElement("small"); description.textContent = profile.description;
      text.append(name, description); button.append(avatar, text);
      button.addEventListener("click", () => { selectedId = profile.id; showProfile(); ui.voiceProfileEditor.open = false; configureDesktop?.(selectedProfile()); });
      return button;
    }));
  }
  function showProfile() {
    const profile = selectedProfile(); selectedId = profile.id;
    ui.voiceProfileName.value = profile.name; ui.voiceProfilePersonality.value = profile.personality;
    ui.voiceLanguage.value = profile.language; ui.voiceChatModel.value = profile.model;
    ui.voiceWebMode.value = profile.webMode || "auto";
    updateVoices(); ui.voiceSpeaker.value = profile.voice;
    ui.voiceTitle.textContent = "Talk to " + profile.name;
    ui.voiceModelLabel.textContent = voiceCatalog.engine;
    ui.voiceFootnote.textContent = "Speak naturally. You can interrupt at any time.";
    ui.voiceUserCaption.textContent = ""; ui.voiceAnswerCaption.textContent = "";
    renderProfiles();
  }
  function saveProfile() {
    const current = selectedProfile();
    const profile = { ...current, name: ui.voiceProfileName.value.trim() || current.name,
      personality: ui.voiceProfilePersonality.value.trim() || current.personality,
      language: ui.voiceLanguage.value, voice: ui.voiceSpeaker.value, model: ui.voiceChatModel.value, webMode: ui.voiceWebMode.value };
    saveProfiles(getProfiles().map((entry) => entry.id === profile.id ? profile : entry));
    ui.voiceTitle.textContent = "Talk to " + profile.name; renderProfiles();
    configureDesktop?.(selectedProfile());
  }
  function enablePreferences(enabled) {
    for (const control of [ui.voiceLanguage, ui.voiceSpeaker, ui.voiceChatModel, ui.voiceWebMode, ui.voiceProfileName, ui.voiceProfilePersonality, ui.voiceAddProfile, ui.companionCharacter, ui.companionSettings, ...ui.voiceProfiles.querySelectorAll("button")]) control.disabled = !enabled;
  }

  function setState(state, message) {
    const labels = {
      idle: ["Ready when you are", "Start a conversation and allow your microphone."],
      loading: ["Getting ready", "Loading your local voice models…"],
      listening: ["I’m listening", "Speak naturally. Pause when you’re finished."],
      thinking: ["Thinking", "Putting your answer into words…"],
      searching: ["Checking the web", "Finding sources for your answer…"],
      speaking: [(sessionProfile?.name || selectedProfile().name) + " is speaking", "You can interrupt by speaking."],
      muted: ["Microphone muted", "Unmute when you’re ready to speak."],
      error: ["Let’s reconnect", "You can try starting the conversation again."]
    };
    ui.voiceVisual.dataset.state = state;
    ui.voiceDialog.dataset.state = state;
    ui.voiceState.textContent = labels[state]?.[0] || state;
    ui.voiceHint.textContent = message || labels[state]?.[1] || "";
  }
  function updateVoices() {
    ui.voiceSpeaker.replaceChildren(...voiceCatalog.voices.filter((voice) => voice.language === ui.voiceLanguage.value).map((voice) => new Option(voice.name + " · " + voice.description, voice.id)));
  }
  function send(data) { if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(data)); }
  function stopAudio() {
    acceptAudio = false;
    for (const source of sources) { source.onended = null; try { source.stop(); } catch {} }
    sources.clear(); nextAudio = 0; audioPending = new Uint8Array(); audioDone = true;
    ui.voiceVisual.style.setProperty("--voice-level", "0");
  }
  function saveReply(interrupted = false) {
    if (replyText.trim() && lastSavedTurn !== replyTurn) {
      onAssistant(replyText, { interrupted, model: sessionProfile.model, voice: true, characterId: sessionProfile.id, characterName: sessionProfile.name, sources: replySources });
      lastSavedTurn = replyTurn;
    }
  }
  function play(bytes) {
    if (!context || context.state === "closed") return;
    const merged = new Uint8Array(audioPending.length + bytes.byteLength);
    merged.set(audioPending); merged.set(new Uint8Array(bytes), audioPending.length);
    const length = merged.length - merged.length % 4;
    audioPending = merged.slice(length);
    if (!length) return;
    const pcm = new Float32Array(merged.buffer.slice(0, length));
    const buffer = context.createBuffer(1, pcm.length, 24000);
    buffer.copyToChannel(pcm, 0);
    const source = context.createBufferSource();
    source.buffer = buffer; source.connect(context.destination);
    nextAudio = Math.max(context.currentTime + .035, nextAudio);
    source.start(nextAudio); nextAudio += buffer.duration; sources.add(source);
    setState("speaking");
    let power = 0; for (const value of pcm) power += value * value;
    ui.voiceVisual.style.setProperty("--voice-level", Math.min(1, Math.sqrt(power / pcm.length) * 8));
    source.onended = () => {
      sources.delete(source);
      if (!sources.size && audioDone && active) {
        ui.voiceVisual.style.setProperty("--voice-level", "0");
        setState(muted ? "muted" : "listening");
      }
    };
  }
  function microphone(pcm) {
    if (!ready || muted || socket?.readyState !== WebSocket.OPEN) return;
    let power = 0; for (const sample of pcm) power += sample * sample;
    const level = Math.sqrt(power / pcm.length);
    const replying = replyExpected || sources.size > 0;
    if (!replying) ui.voiceVisual.style.setProperty("--voice-level", Math.min(1, level * 15));
    if (socket.bufferedAmount >= 384000) { fail("The voice connection is falling behind. Please reconnect."); return; }
    if (speaking) {
      socket.send(pcm.buffer);
      silentFrames = level < Math.max(.010, noiseFloor * 1.8) ? silentFrames + 1 : 0;
      if (silentFrames >= 9) {
        speaking = false; speechFrames = silentFrames = 0;
        send({ type: "speech_end" }); send({ type: "commit" }); setState("thinking");
      }
      return;
    }

    microphoneLeadIn.push(pcm.buffer);
    if (microphoneLeadIn.length > 4) microphoneLeadIn.shift();
    const threshold = replying ? Math.max(.030, noiseFloor * 3.6 + .006) : Math.max(.016, noiseFloor * 2.8);
    if (level < threshold) {
      speechFrames = 0;
      if (!replying && ui.voiceVisual.dataset.state === "listening") noiseFloor = noiseFloor * .96 + level * .04;
      return;
    }
    if (++speechFrames < (replying ? 3 : 2)) return;
    speaking = true; silentFrames = 0; replyExpected = false;
    stopAudio(); send({ type: "speech_start" }); setState("listening");
    for (const frames of microphoneLeadIn.splice(0)) socket.send(frames);
  }
  function receive(event) {
    if (event.data instanceof ArrayBuffer) { if (acceptAudio) play(event.data); return; }
    const data = JSON.parse(event.data);
    if (data.type === "ready") {
      sessionProfile.model = data.model;
      ready = true; ui.voiceMute.disabled = false; ui.voiceInterrupt.disabled = false; setState("listening");
    } else if (data.type === "state") setState(data.state, data.message);
    else if (data.type === "transcript") {
      ui.voiceUserCaption.textContent = data.text;
    } else if (data.type === "no_speech") {
      replyExpected = false;
      setState(muted ? "muted" : "listening");
    } else if (data.type === "user") {
      replyExpected = true;
      replyText = ""; replyTurn = data.turn; replySources = [];
      ui.voiceUserCaption.textContent = data.text;
      ui.voiceAnswerCaption.textContent = "";
      onUser(data.text, { characterId: sessionProfile.id, characterName: sessionProfile.name });
    } else if (data.type === "reply") {
      replyText = data.text; replyTurn = data.turn;
      ui.voiceAnswerCaption.textContent = data.text;
      ui.voiceAnswerCaption.scrollIntoView({ block: "nearest" });
    } else if (data.type === "audio_start") {
      if (!replyExpected || speaking) return;
      acceptAudio = true;
      audioDone = false;
      ui.voiceFootnote.textContent = "First audio in " + (data.latencyMs / 1000).toFixed(2) + "s · You can interrupt at any time.";
    } else if (data.type === "reply_done") {
      replyExpected = false; acceptAudio = false;
      replyText = data.text; replyTurn = data.turn;
      replySources = data.sources || [];
      saveReply(data.interrupted);
      audioDone = true;
      if (!sources.size) setState(muted ? "muted" : "listening");
    } else if (data.type === "interrupted") { replyExpected = false; stopAudio(); }
    else if (data.type === "error") fail(data.message);
  }
  async function start() {
    if (active) { stop(); return; }
    const generation = ++sessionGeneration;
    ui.voiceError.hidden = true;
    let initial;
    sessionProfile = { ...selectedProfile() };
    try { initial = getContext(sessionProfile); } catch (error) { fail(error.message); return; }
    active = true; ready = false; muted = false;
    ui.voiceDialog.dataset.active = "true";
    ui.voiceStart.dataset.active = "true"; ui.voiceStart.querySelector("span").textContent = "End conversation";
    enablePreferences(false);
    ui.voiceUserCaption.textContent = ""; ui.voiceAnswerCaption.textContent = "";
    replyText = ""; replyTurn = undefined; lastSavedTurn = undefined; replySources = [];
    setState("loading");
    try {
      if (!navigator.mediaDevices?.getUserMedia || !window.AudioWorkletNode) throw new Error("Use Chrome at localhost to enable microphone access.");
      const audioContext = new AudioContext({ sampleRate: 24000 }); context = audioContext;
      await audioContext.resume();
      if (!active || generation !== sessionGeneration) { void audioContext.close().catch(() => {}); return; }
      const inputStream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false });
      if (!active || generation !== sessionGeneration) { inputStream.getTracks().forEach((track) => track.stop()); void audioContext.close().catch(() => {}); return; }
      stream = inputStream;
      await audioContext.audioWorklet.addModule("/voice-capture.js");
      if (!active || generation !== sessionGeneration) { inputStream.getTracks().forEach((track) => track.stop()); return; }
      capture = new AudioWorkletNode(audioContext, "voice-capture");
      capture.port.onmessage = (event) => microphone(event.data);
      input = audioContext.createMediaStreamSource(inputStream); input.connect(capture);
      // A zero-gain output keeps the capture worklet processing without microphone feedback.
      const silence = context.createGain(); silence.gain.value = 0; capture.connect(silence); silence.connect(context.destination);
      socket = new WebSocket(location.origin.replace(/^http/, "ws") + "/api/voice/ws");
      socket.binaryType = "arraybuffer";
      socket.onopen = () => { if (active && generation === sessionGeneration) send({ type: "start", ...initial, language: sessionProfile.language, voice: sessionProfile.voice, model: sessionProfile.model, assistantName: sessionProfile.name, personality: sessionProfile.personality, webMode: sessionProfile.webMode }); };
      socket.onmessage = (event) => { if (active && generation === sessionGeneration) receive(event); };
      socket.onerror = () => { if (generation === sessionGeneration) fail("Could not connect to SimoAI’s voice service."); };
      socket.onclose = () => { if (active && generation === sessionGeneration) fail("Voice disconnected. Start again to reconnect."); };
      localStorage.setItem("simoai-voice-settings", JSON.stringify({ profileId: sessionProfile.id }));
    } catch (error) {
      if (generation === sessionGeneration) fail(error.name === "NotAllowedError" ? "Microphone access was blocked. Allow it in Chrome’s address bar, then start again." : error.message);
    }
  }
  function stop() {
    const wasActive = active;
    sessionGeneration++;
    active = false; ready = false;
    ui.voiceDialog.dataset.active = "false";
    saveReply(true); stopAudio();
    if (socket) { socket.onclose = null; socket.onerror = null; socket.close(); socket = undefined; }
    capture?.disconnect(); input?.disconnect();
    stream?.getTracks().forEach((track) => track.stop());
    void context?.close().catch(() => {});
    context = undefined; capture = undefined; input = undefined; stream = undefined;
    speaking = false; speechFrames = 0; silentFrames = 0; muted = false;
    noiseFloor = .005; replyExpected = false; microphoneLeadIn.length = 0;
    ui.voiceStart.dataset.active = "false"; ui.voiceStart.querySelector("span").textContent = "Start talking";
    ui.voiceMute.disabled = true; ui.voiceInterrupt.disabled = true;
    ui.voiceMute.setAttribute("aria-pressed", "false"); ui.voiceMute.querySelector("span").textContent = "Mute";
    enablePreferences(true);
    setState("idle"); if (wasActive) onEnd();
  }
  function fail(message) { stop(); ui.voiceError.textContent = message; ui.voiceError.hidden = false; setState("error"); }
  function close() { stop(); if (companion) companion.window.close(); else ui.voiceDialog.close(); }
  function open() {
    if (companion) { companion.window.focus(); return; }
    if (!active) { ui.voiceError.hidden = true; setState("idle"); selectedId = getSelectedProfile() || selectedId; showProfile(); }
    if (!ui.voiceDialog.open) ui.voiceDialog.showModal();
  }
  async function floatCompanion() {
    if (companion) { companion.window.focus(); return; }
    if (!window.documentPictureInPicture) {
      open(); ui.voiceError.textContent = "The floating desktop companion needs Chrome or Edge on a desktop computer."; ui.voiceError.hidden = false; return;
    }
    try {
      const floating = await window.documentPictureInPicture.requestWindow({ width: 340, height: 550 });
      if (!active) { selectedId = getSelectedProfile() || selectedId; showProfile(); ui.voiceError.hidden = true; setState("idle"); }
      const state = { window: floating, returnToTab: false }; companion = state;
      floating.document.title = "SimoAI Companion";
      const base = floating.document.createElement("base"); base.href = location.href; floating.document.head.append(base);
      for (const sheet of document.styleSheets) {
        if (!sheet.href || !["/styles.css", "/voice.css"].includes(new URL(sheet.href).pathname)) continue;
        const style = floating.document.createElement("style"); style.textContent = [...sheet.cssRules].filter((rule) => rule.type !== CSSRule.FONT_FACE_RULE).map((rule) => rule.cssText).join("\n"); floating.document.head.append(style);
      }
      // Reuse font bytes from the opener; PiP documents may defer network font loads.
      companionFontData ||= fetch("/fonts/space-grotesk-variable.ttf").then((response) => { if (!response.ok) throw new Error("Font unavailable"); return response.arrayBuffer(); }).catch(() => { companionFontData = undefined; return undefined; });
      void companionFontData.then(async (bytes) => {
        if (!bytes || floating.closed) return;
        const face = new floating.FontFace("Space Grotesk", bytes, { weight: "300 700" });
        await face.load(); if (!floating.closed) floating.document.fonts.add(face);
      }).catch(() => {});
      floating.document.body.className = "companion-mode" + (document.body.classList.contains("motion-paused") ? " motion-paused" : "");
      ui.voiceDialog.close(); floating.document.body.append(ui.voiceDialog); ui.voiceDialog.show();
      ui.voicePopout.setAttribute("aria-label", "Return to SimoAI"); ui.voicePopout.title = "Return to SimoAI";
      ui.openCompanion.setAttribute("aria-pressed", "true");
      floating.addEventListener("pagehide", () => {
        if (companion !== state) return;
        if (!state.returnToTab) stop();
        ui.voiceDialog.close(); anchor.after(ui.voiceDialog); companion = undefined;
        ui.voicePopout.setAttribute("aria-label", "Float companion"); ui.voicePopout.title = "Float companion";
        ui.openCompanion.setAttribute("aria-pressed", "false"); ui.companionSettings.setAttribute("aria-expanded", "false");
        ui.companionCompact.setAttribute("aria-pressed", "false"); ui.companionCompact.setAttribute("aria-label", "Compact companion"); ui.companionCompact.title = "Compact companion";
        if (state.returnToTab) ui.voiceDialog.showModal();
      }, { once: true });
    } catch (error) { open(); ui.voiceError.textContent = "Could not open the companion. " + error.message; ui.voiceError.hidden = false; }
  }
  document.getElementById("openVoice").addEventListener("click", open);
  document.getElementById("voiceMic").addEventListener("click", open);
  ui.openCompanion.addEventListener("click", async () => {
    ui.openCompanion.disabled = true;
    try {
      if (!(await openDesktop?.(selectedProfile()))) await floatCompanion();
    } finally { ui.openCompanion.disabled = false; }
  });
  ui.voicePopout.addEventListener("click", () => { if (companion) { companion.returnToTab = true; companion.window.close(); } else void floatCompanion(); });
  ui.companionSettings.addEventListener("click", () => {
    if (!companion) return;
    if (companion.window.document.body.classList.contains("companion-mini")) resizeCompanion(false);
    const expanded = companion.window.document.body.classList.toggle("companion-expanded");
    ui.companionSettings.setAttribute("aria-expanded", String(expanded));
  });
  function resizeCompanion(compact) {
    if (!companion) return;
    companion.window.document.body.classList.toggle("companion-mini", compact);
    companion.window.document.body.classList.remove("companion-expanded");
    ui.companionSettings.setAttribute("aria-expanded", "false");
    ui.companionCompact.setAttribute("aria-pressed", String(compact));
    ui.companionCompact.setAttribute("aria-label", compact ? "Expand companion" : "Compact companion");
    ui.companionCompact.title = compact ? "Expand companion" : "Compact companion";
    companion.window.resizeTo(compact ? 260 : 340, compact ? 350 : 550);
  }
  ui.companionCompact.addEventListener("click", () => resizeCompanion(!companion.window.document.body.classList.contains("companion-mini")));
  document.addEventListener("simoai-motion", () => companion?.window.document.body.classList.toggle("motion-paused", document.body.classList.contains("motion-paused")));
  ui.companionCharacter.addEventListener("change", () => { selectedId = ui.companionCharacter.value; showProfile(); configureDesktop?.(selectedProfile()); });
  ui.voiceClose.addEventListener("click", close);
  ui.voiceDialog.addEventListener("cancel", (event) => { event.preventDefault(); close(); });
  ui.voiceStart.addEventListener("click", start);
  ui.voiceLanguage.addEventListener("change", () => { updateVoices(); saveProfile(); });
  for (const field of [ui.voiceSpeaker, ui.voiceChatModel, ui.voiceWebMode, ui.voiceProfileName, ui.voiceProfilePersonality]) field.addEventListener("change", saveProfile);
  ui.voiceAddProfile.addEventListener("click", () => {
    const profile = { ...selectedProfile(), id: crypto.randomUUID(), name: "New character", description: "Your custom character", personality: "Be friendly, clear and curious. Develop your own conversational style." };
    saveProfiles([...getProfiles(), profile]); selectedId = profile.id; showProfile();
    ui.voiceProfileEditor.open = true; ui.voiceProfileName.focus(); ui.voiceProfileName.select();
  });
  ui.voiceMute.addEventListener("click", () => {
    muted = !muted; stream?.getAudioTracks().forEach((track) => { track.enabled = !muted; });
    speechFrames = silentFrames = 0; microphoneLeadIn.length = 0;
    if (speaking) { speaking = false; send({ type: "commit" }); }
    ui.voiceMute.setAttribute("aria-pressed", String(muted));
    ui.voiceMute.querySelector("span").textContent = muted ? "Unmute" : "Mute";
    setState(muted ? "muted" : sources.size ? "speaking" : "listening");
  });
  ui.voiceInterrupt.addEventListener("click", () => { stopAudio(); send({ type: "interrupt" }); setState(muted ? "muted" : "listening"); });
  window.addEventListener("pagehide", stop);
  return { close, selectedProfile, get active() { return active; }, get floating() { return Boolean(companion); } };
}
