import { setupMemory } from "./memory.js";
import * as pdfjsLib from "./vendor/pdfjs/pdf.min.js";
import { renderMarkdown } from "./markdown.js";
import { createVoiceController, normalizeVoiceProfiles } from "./voice.js";
import { coreMarkup } from "./core.js";
import { createTitleManager } from "./titles.js";

const STORAGE_KEY = "simo-ai-state-v1";
pdfjsLib.GlobalWorkerOptions.workerSrc = "/vendor/pdfjs/pdf.worker.min.js";
const elements = Object.fromEntries([
  "messages", "messageTemplate", "chatForm", "messageInput", "attachmentTray", "attachButton", "fileInput", "dropHint", "sendButton", "sendLabel", "stopButton",
  "imageSizeControl", "imageSize", "generationOptions", "videoSize", "videoLength", "videoQuality", "videoSeed", "enhancePrompt", "negativePrompt", "videoModeBadge", "composerModel",
  "newChat", "deleteChat", "renameChat", "exportChat", "quitSimoAI", "conversationList", "historySearch", "historyCount", "conversationTitle", "assistantName", "personality", "provider", "model",
  "providerBadge", "statusDot", "statusLabel", "statusHelp", "modelAvailability", "toggleSidebar", "closeSidebar", "webMode", "webControl", "titlePending", "localClock", "motionToggle"
].map((id) => [id, document.getElementById(id)]));
const db = await openDatabase();
const state = await loadState();
setupMemory(() => state.chats);
const pendingAttachments = [];
const watchers = new Set();
const submitting = new Set();
const specialistVideoModels = ["ltx-2.3", "wan2.2-i2v-14b", "kandinsky-5-lite"];
const isVideoModel = (model) => [...specialistVideoModels, "ltx-2.5", "wan2.2-ti2v-5b"].includes(model);
const videoAvailability = new Map();
let processingFiles = 0;
let voiceController;
let voiceChat;
let desktopVoiceActive = false;
let desktopInboxPending = false;
const titleManager = createTitleManager({
  getChats: () => state.chats, voiceActive: () => voiceController?.active || desktopVoiceActive,
  changed(chat) {
    saveState(); renderHistory();
    if (activeChat() === chat) { elements.conversationTitle.textContent = chat.title; elements.conversationTitle.title = chat.title; elements.titlePending.hidden = chat.titleStatus !== "pending"; }
  }
});
const updateClock = () => { elements.localClock.textContent = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false }); };
updateClock(); setInterval(updateClock, 30000);
document.body.classList.toggle("motion-paused", state.motion === false);
elements.motionToggle.setAttribute("aria-pressed", String(state.motion !== false));
elements.motionToggle.addEventListener("click", () => {
  state.motion = state.motion === false; document.body.classList.toggle("motion-paused", !state.motion);
  elements.motionToggle.setAttribute("aria-pressed", String(state.motion)); document.dispatchEvent(new Event("simoai-motion")); saveState();
  void sendDesktopProfile(voiceController?.selectedProfile());
});
document.addEventListener("visibilitychange", () => document.body.classList.toggle("background-paused", document.hidden));

elements.assistantName.value = state.assistantName;
elements.personality.value = state.personality;
syncControlsFromChat();
render();
updateProviderHelp();
for (const chat of state.chats) if (chat.job) watchJob(chat, chat.job.id);
voiceController = createVoiceController({
  getProfiles: () => state.voiceProfiles,
  saveProfiles(profiles) {
    const previous = state.voiceProfiles;
    state.voiceProfiles = normalizeVoiceProfiles(profiles);
    for (const chat of state.chats) {
      const oldProfile = previous.find((profile) => profile.id === chat.voiceProfileId);
      const profile = state.voiceProfiles.find((profile) => profile.id === chat.voiceProfileId);
      if (profile && chat.title === oldProfile?.name) chat.title = profile.name;
    }
    saveState(); render();
  },
  getSelectedProfile: () => activeChat().voiceProfileId,
  async openDesktop(profile) {
    try {
      const response = await sendDesktopProfile(profile, true);
      if (response.status === 501 || response.status === 404) return false;
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not open the desktop companion.");
      const help = result.shortcut ? `${result.shortcut} starts and stops voice. Click the mascot to open SimoAI.` : "Right-click the mascot and choose Talk.";
      setStatus("ready", "Companion open", help);
    } catch (error) { setStatus("error", "Could not open companion", error.message); }
    return true;
  },
  configureDesktop(profile) { void sendDesktopProfile(profile); },
  getContext(profile) {
    if (state.chats.some((chat) => chat.job) || submitting.size) throw new Error("Finish the current request before starting voice.");
    voiceChat = getVoiceChat(profile);
    voiceChat.model = profile.model;
    voiceChat.webMode = profile.webMode;
    switchChat(voiceChat.id, true);
    return { messages: voiceChat.messages.slice(-12).map(({ role, content, error }) => ({ role, content: (content || "").slice(0, 2000), error })) };
  },
  onUser(content, metadata) {
    if (!voiceChat) return;
    if (voiceChat.title === "New chat") voiceChat.title = makeTitle(content);
    voiceChat.messages.push({ role: "user", content, voice: true, ...metadata });
    titleManager.begin(voiceChat);
    voiceChat.updatedAt = Date.now(); saveState(); render();
  },
  onAssistant(content, metadata) {
    if (!voiceChat) return;
    voiceChat.messages.push({ role: "assistant", content, ...metadata });
    voiceChat.updatedAt = Date.now(); saveState(); render();
  },
  onEnd() { voiceChat = undefined; setTimeout(() => titleManager.resume(), 600); }
});
titleManager.resume();
void syncDesktopInbox();
document.addEventListener("visibilitychange", () => { if (!document.hidden) void syncDesktopInbox(); });
setInterval(() => { if (!document.hidden) void syncDesktopInbox(); }, 2500);
setInterval(() => { if (!activeChat().job) updateProviderHelp(); }, 30000);
elements.toggleSidebar.addEventListener("click", () => setSidebar(!document.body.classList.contains("sidebar-open")));
elements.closeSidebar.addEventListener("click", () => setSidebar(false));
document.addEventListener("keydown", (event) => { if (event.key === "Escape") setSidebar(false); });
elements.quitSimoAI.addEventListener("click", async () => {
  if (!confirm("Quit SimoAI, stop active requests, and free port 3000?")) return;
  elements.quitSimoAI.disabled = true;
  elements.quitSimoAI.querySelector("span").textContent = "Closing SimoAI...";
  try {
    const response = await fetch("/api/shutdown", { method: "POST", keepalive: true });
    if (!response.ok) throw new Error("The local server did not accept the shutdown request.");
    document.title = "SimoAI closed";
    try { window.close(); } catch {}
    setTimeout(() => { location.replace("about:blank"); }, 300);
  } catch (error) {
    elements.quitSimoAI.disabled = false;
    elements.quitSimoAI.querySelector("span").textContent = "Quit SimoAI";
    setStatus("error", "Could not quit", error.message);
  }
});
function setSidebar(open) {
  document.body.classList.toggle("sidebar-open", open); elements.closeSidebar.hidden = !open; elements.toggleSidebar.setAttribute("aria-expanded", String(open));
  syncSidebarAccess();
}
function syncSidebarAccess() {
  const sidebar = document.querySelector(".sidebar");
  const closed = matchMedia("(max-width:800px)").matches && !document.body.classList.contains("sidebar-open");
  if (closed && sidebar.contains(document.activeElement)) elements.toggleSidebar.focus();
  sidebar.inert = closed;
}
matchMedia("(max-width:800px)").addEventListener("change", syncSidebarAccess);
syncSidebarAccess();

elements.chatForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const chat = activeChat();
  if (chat.job || submitting.has(chat.id) || processingFiles) return;
  let prompt = elements.messageInput.value.trim();
  if (!prompt && !pendingAttachments.length) return;
  if (["flux.1-schnell", "qwen-image-2.1", "z-image-turbo"].includes(chat.model) && (!prompt || pendingAttachments.length)) return setStatus("error", "Text prompt needed", "Image generation needs a description without attachments.");
  if (isVideoModel(chat.model) && (pendingAttachments.length > 1 || pendingAttachments.some((file) => !file.preview))) return setStatus("error", "One reference image", "Video generation accepts one PNG, JPEG or WebP image.");
  if (!prompt) prompt = isVideoModel(chat.model) ? "Animate this image with subtle natural motion and a slow camera push-in." : "Describe or summarize the attached file.";
  const attachments = pendingAttachments.map(({ name, type, preview, pages, scanned, width, height }) => ({ name, type, preview, pages, scanned, width, height }));
  const context = pendingAttachments.map((file) => file.promptText).join("\n\n");
  const message = { role: "user", prompt, content: context ? `${prompt}\n\n${context}` : prompt, attachments };
  chat.messages.push(message);
  titleManager.begin(chat);
  chat.updatedAt = Date.now();
  const settings = { ...generationSettings(), sourceWidth: attachments[0]?.width, sourceHeight: attachments[0]?.height };
  submitting.add(chat.id);
  chat.job = { stage: "Connecting", createdAt: Date.now() };
  pendingAttachments.length = 0;
  elements.messageInput.value = "";
  elements.messageInput.style.height = "auto";
  renderAttachments(); render();
  try {
    await titleManager.request(chat);
    const response = await fetch("/api/jobs", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ conversationId: chat.id, ...settings, provider: chat.provider, model: chat.model, assistantName: state.assistantName, personality: state.personality, messages: chat.messages.filter((item) => !item.error).slice(-20) })
    });
    const job = await response.json();
    if (!response.ok) throw new Error(job.error || "Could not start the request.");
    if (!state.chats.includes(chat)) { await fetch(`/api/jobs/${job.id}`, { method: "DELETE" }); return; }
    chat.job = job; saveState(); watchJob(chat, job.id);
  } catch (error) {
    chat.messages.push({ role: "assistant", content: error.message, error: true }); delete chat.job;
  } finally { submitting.delete(chat.id); saveState(); render(); }
});

elements.stopButton.addEventListener("click", async () => {
  const chat = activeChat();
  if (!chat.job?.id) return;
  try {
    const response = await fetch(`/api/jobs/${chat.job.id}`, { method: "DELETE" });
    if (!response.ok) throw new Error("Could not stop the request. Try again.");
    elements.stopButton.disabled = true;
  } catch (error) { setStatus("error", "Stop failed", error.message); }
});
elements.newChat.addEventListener("click", () => {
  const chat = makeConversation("ollama", "auto"); state.chats.unshift(chat); switchChat(chat.id);
});
elements.deleteChat.addEventListener("click", async () => {
  const chat = activeChat();
  if (!confirm(`Delete "${chat.title}"?`)) return;
  titleManager.manual(chat);
  if (chat.job?.id) await fetch(`/api/jobs/${chat.job.id}`, { method: "DELETE" }).catch(() => {});
  try {
    const response = await fetch("/api/memory/forget-source", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ source: `chat:${chat.id}` }) });
    if (!response.ok) throw new Error("Could not remove this conversation's saved memory. Try deleting again.");
  } catch (error) { setStatus("error", "Delete failed", error.message); return; }
  state.chats = state.chats.filter((item) => item.id !== chat.id);
  if (!state.chats.length) state.chats.push(makeConversation("ollama", "auto")); switchChat(state.chats[0].id);
});
elements.renameChat.addEventListener("click", () => {
  const title = window.prompt("Conversation name", activeChat().title);
  if (title?.trim()) { titleManager.manual(activeChat()); activeChat().title = title.trim().slice(0, 80); saveState(); render(); }
});
elements.exportChat.addEventListener("click", () => {
  const chat = activeChat();
  const text = `# ${chat.title}\n\n` + chat.messages.map((message) => `## ${message.role === "user" ? "You" : state.assistantName}\n\n${message.prompt && message.role === "user" ? message.prompt : message.content}${message.image ? `\n\n[Image](${location.origin}${message.image})` : ""}${message.video ? `\n\n[Video](${location.origin}${message.video})` : ""}`).join("\n\n");
  download(new Blob([text], { type: "text/markdown" }), `${chat.title.replace(/[^a-z0-9 -]/gi, "").slice(0, 50) || "conversation"}.md`);
});
for (const input of [elements.assistantName, elements.personality]) input.addEventListener("input", () => {
  state.assistantName = elements.assistantName.value.trim() || "SimoAI";
  state.personality = elements.personality.value.trim() || "Helpful, clear, beginner-friendly, and encouraging."; saveState();
});
elements.provider.addEventListener("change", () => {
  const chat = activeChat(); chat.provider = elements.provider.value;
  if (chat.provider !== "ollama" && (chat.model === "auto" || chat.model.startsWith("qwen3-coder"))) chat.model = "qwen3:14b";
  syncControlsFromChat(); saveState(); render(); updateProviderHelp();
});
elements.model.addEventListener("change", () => {
  const chat = activeChat(); chat.model = elements.model.value;
  if (chat.model === "kandinsky-5-lite") { pendingAttachments.length = 0; renderAttachments(); }
  if (!["flux.1-schnell", "qwen-image-2.1", "z-image-turbo"].includes(chat.model) && !isVideoModel(chat.model)) chat.provider = "ollama";
  elements.provider.value = chat.provider; saveState(); render(); updateProviderHelp();
});
for (const id of ["imageSize", "videoSize", "videoLength", "videoQuality", "videoSeed", "enhancePrompt", "negativePrompt"]) elements[id].addEventListener("change", () => { activeChat().generation = generationSettings(); saveState(); });
elements.webMode.addEventListener("change", () => { activeChat().webMode = elements.webMode.value; saveState(); });
elements.historySearch.addEventListener("input", renderHistory);
elements.messageInput.addEventListener("input", () => { elements.messageInput.style.height = "auto"; elements.messageInput.style.height = `${elements.messageInput.scrollHeight}px`; });
elements.messageInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing) { event.preventDefault(); if (!elements.sendButton.disabled) elements.chatForm.requestSubmit(); }
});
elements.attachButton.addEventListener("click", () => elements.fileInput.click());
elements.fileInput.addEventListener("change", () => { addFiles(elements.fileInput.files); elements.fileInput.value = ""; });
elements.messageInput.addEventListener("paste", (event) => { if (event.clipboardData.files.length) { event.preventDefault(); addFiles(event.clipboardData.files); } });
for (const eventName of ["dragenter", "dragover"]) elements.chatForm.addEventListener(eventName, (event) => { event.preventDefault(); elements.chatForm.classList.add("dragging"); });
for (const eventName of ["dragleave", "drop"]) elements.chatForm.addEventListener(eventName, (event) => { event.preventDefault(); elements.chatForm.classList.remove("dragging"); });
elements.chatForm.addEventListener("drop", (event) => addFiles(event.dataTransfer.files));

async function watchJob(chat, id) {
  if (watchers.has(id)) return;
  watchers.add(id); let failures = 0;
  try {
    while (state.chats.includes(chat) && chat.job?.id === id) {
      try {
        const response = await fetch(`/api/jobs/${id}`); const job = await response.json();
        if (!response.ok) {
          if (response.status === 404) { finishJob(chat, { status: "error", error: job.error }); break; }
          throw new Error(job.error || "Status unavailable");
        }
        const changedOutputs = (chat.job.outputs?.length || 0) !== (job.outputs?.length || 0);
        failures = 0; chat.job = job;
        if (["complete", "error", "cancelled"].includes(job.status)) { finishJob(chat, job); break; }
        saveState(); if (activeChat() === chat) { if (changedOutputs) render(); else renderProgress(chat); }
      } catch {
        failures++; if (activeChat() === chat) setStatus("error", "Reconnecting", "The request may still be running. Reconnecting to the local server.");
      }
      await new Promise((resolve) => setTimeout(resolve, failures ? Math.min(10000, failures * 2000) : 1500));
    }
  } finally { watchers.delete(id); }
}
function finishJob(chat, job) {
  const outputs = job.result?.outputs || job.outputs;
  if (outputs?.length) {
    for (const output of outputs) chat.messages.push(outputMessage(output));
    if (job.status === "cancelled") chat.messages.push({ role: "assistant", content: "Stopped. Completed results are kept above.", error: true });
  } else if (job.status === "complete") {
    const data = job.result;
    chat.messages.push({ role: "assistant", content: data.message?.content || "", provider: data.provider, model: data.model, image: data.image, imageWidth: data.imageWidth, imageHeight: data.imageHeight, video: data.video, prompt: data.prompt, settings: data.settings, mode: data.mode, reason: data.reason, route: data.route, warning: data.warning, sources: data.sources });
  } else chat.messages.push({ role: "assistant", content: job.error || "Request stopped.", error: true });
  delete chat.job; chat.updatedAt = Date.now(); saveState(); render(); if (activeChat() === chat) updateProviderHelp();
}

function outputMessage(output) {
  if (output.status !== "complete") return { role: "assistant", content: `${output.tool}: ${output.error}`, error: true };
  const data = output.result;
  return { ...data, role: "assistant", content: data.message?.content || "", elapsedMs: output.elapsedMs };
}

function mediaUrl(reference) {
  const url = new URL(reference, location.origin);
  if (url.origin === location.origin && url.pathname.startsWith("/api/")) url.searchParams.set("v", "3");
  return url.href;
}

function render() {
  const chat = activeChat(); elements.conversationTitle.textContent = chat.title;
  elements.conversationTitle.title = chat.title;
  elements.titlePending.hidden = chat.titleStatus !== "pending";
  elements.providerBadge.textContent = modelLabel(chat.model);
  elements.providerBadge.dataset.mode = chat.model === "auto" ? "auto" : chat.model.startsWith("qwen3-coder") ? "coding" : "manual";
  updateComposer(); renderHistory(); elements.messages.replaceChildren();
  if (!chat.messages.length) {
    const empty = document.createElement("div"); empty.className = "empty-state";
    const imageMode = ["flux.1-schnell", "qwen-image-2.1", "z-image-turbo"].includes(chat.model); const videoMode = isVideoModel(chat.model);
    empty.innerHTML = `<div class="welcome-topline"><span class="signal-dot"></span> YOUR PERSONAL INTELLIGENCE</div>${coreMarkup("welcome-core")}<p class="eyebrow welcome-label">SIMOAI / READY WHEN YOU ARE</p><h2>${videoMode ? "Set the world in motion." : imageMode ? "Give imagination a shape." : "At your service."}</h2><p class="welcome-description">${videoMode ? "Turn a scene or reference into something moving." : imageMode ? "Describe what you see. Let’s bring it into focus." : "A thought, a question, a world to create. Where shall we begin?"}</p><div class="suggestions"></div><div class="welcome-footnote"><span>TEXT</span><span>VISION</span><span>CREATION</span><span>VOICE</span></div>`;
    const examples = videoMode ? [["A gentle camera push-in, subtle natural motion, preserve the scene and lighting.", "Animate a reference"], ["A quiet mountain lake at sunrise, mist drifts over the water, camera glides slowly forward.", "Mountain sunrise"]] : imageMode ? [["A glass greenhouse on the moon, Earth rising in the distance, cinematic science fiction concept art.", "Lunar greenhouse"]] : [["Write a JavaScript function that parses quoted chat commands, with unit tests.", "Write code"], ["Summarize the attached PDF.", "Read a document"], ["Create an image of a quiet mountain lake at sunrise.", "Create an image"]];
    if (chat.model === "kandinsky-5-lite") examples.shift();
    if (chat.model === "wan2.2-i2v-14b") examples.pop();
    for (const [prompt, title] of examples) {
      const button = document.createElement("button"); button.className = "suggestion"; button.type = "button";
      const label = document.createElement("span"); label.textContent = title; const arrow = document.createElement("span"); arrow.textContent = "↗"; arrow.setAttribute("aria-hidden", "true"); button.append(label, arrow);
      button.addEventListener("click", () => {
        elements.messageInput.value = prompt; elements.messageInput.dispatchEvent(new Event("input"));
        if (title === "Animate a reference" && !pendingAttachments.some((file) => file.preview)) elements.fileInput.click();
        else elements.messageInput.focus();
      }); empty.querySelector(".suggestions").append(button);
    }
    elements.messages.append(empty);
  }
  for (const message of chat.messages) renderMessage(message);
  for (const output of chat.job?.outputs || []) renderMessage(outputMessage(output));
  if (chat.job) renderProgress(chat);
  icons(); elements.messages.scrollTop = elements.messages.scrollHeight;
}
function renderMessage(message) {
  const node = elements.messageTemplate.content.firstElementChild.cloneNode(true); node.classList.add(message.role);
  if (message.error) node.classList.add("error-message");
  node.querySelector(".message-role").textContent = message.role === "user" ? "You" : message.characterName || state.assistantName;
  const text = node.querySelector(".message-content");
  if (message.role === "assistant" && !message.error) {
    renderMarkdown(text, message.content || "");
    for (const link of text.querySelectorAll("a")) { link.target = "_blank"; link.rel = "noopener noreferrer"; }
    for (const pre of text.querySelectorAll("pre")) pre.append(actionButton("copy", "Copy code", () => copyText(pre.querySelector("code")?.textContent || pre.textContent)));
    for (const pre of text.querySelectorAll("pre")) {
      const code = pre.querySelector("code");
      if (code && (/language-(html|css|javascript|js|svg)/.test(code.className) || /<!doctype html|<html/i.test(code.textContent))) pre.append(actionButton("code-2", "Open in Studio", () => {
        const type = /language-(css|javascript|js|svg)/.exec(code.className)?.[1];
        const path = type === "css" ? "styles.css" : type === "svg" ? "drawing.svg" : type ? "script.js" : "index.html";
        const key = crypto.randomUUID();
        localStorage.setItem(`studio-import:${key}`, JSON.stringify({ path, content:code.textContent }));
        window.open(`/studio.html?import=${key}`, "_blank", "noopener");
      }));
    }

  } else text.textContent = message.prompt || message.content;
  if (message.model) {
    const badge = document.createElement("span"); badge.className = "message-model"; badge.textContent = modelLabel(message.model); node.querySelector(".message-role").append(badge);
  }
  if (message.image) {
    const link = document.createElement("a"); link.className = "generated-image-link"; link.href = mediaUrl(message.image); link.target = "_blank"; link.rel = "noopener";
    const image = document.createElement("img"); image.className = "generated-image"; image.src = mediaUrl(message.image); image.alt = message.prompt || "Generated image"; link.append(image); node.append(link);
  }
  if (message.video) {
    const video = document.createElement("video"); video.className = "generated-video"; video.src = mediaUrl(message.video); video.controls = true; video.playsInline = true; video.preload = "metadata"; node.append(video);
  }
  if (message.attachments?.length) {
    const list = document.createElement("div"); list.className = "message-attachments";
    for (const file of message.attachments) {
      const item = document.createElement(file.preview ? "img" : "span"); item.className = file.preview ? "message-attachment-image" : "message-attachment-file";
      if (file.preview) { item.src = file.preview; item.alt = file.name; } else item.textContent = file.name; list.append(item);
    }
    node.append(list);
  }
  if (message.role === "assistant") {
    if (message.sources?.length) {
      const details = document.createElement("details"); details.className = "web-sources";
      const summary = document.createElement("summary"); summary.textContent = `Sources · ${message.sources.length}`; details.append(summary);
      for (const source of message.sources) {
        let url; try { url = new URL(source.url); } catch { continue; }
        if (!["https:", "http:"].includes(url.protocol)) continue;
        const link = document.createElement("a"); link.href = url.href; link.target = "_blank"; link.rel = "noopener noreferrer";
        const title = document.createElement("strong"); title.textContent = source.title || url.hostname;
        const meta = document.createElement("span"); meta.textContent = `${url.hostname}${source.read === false ? " · Search snippet only" : ""}`;
        link.append(title, meta); details.append(link);
      }
      node.append(details);
    }
    const actions = document.createElement("div"); actions.className = "message-actions";
    if (message.content) actions.append(actionButton("copy", "Copy answer", () => copyText(message.content)));
    if (message.image || message.video) {
      const link = document.createElement("a"); link.className = "icon-button"; link.href = mediaUrl(message.video || message.image); link.download = message.video ? "simoai-video.mp4" : "simoai-image.png"; link.title = "Download"; link.setAttribute("aria-label", "Download"); link.innerHTML = '<i data-lucide="download" aria-hidden="true"></i>'; actions.append(link);
    }
    if (message.image) {
      const animate = document.createElement("button"); animate.className = "animate-button"; animate.type = "button"; animate.innerHTML = '<i data-lucide="clapperboard" aria-hidden="true"></i> Animate'; animate.disabled = Boolean(activeChat().job);
      animate.addEventListener("click", () => animateImage(message.image)); actions.append(animate);
    }
    node.append(actions);
    if (message.reason || message.settings || message.warning || message.elapsedMs) {
      const details = document.createElement("details"); details.className = "result-details";
      const summary = document.createElement("summary"); summary.textContent = message.settings ? `${message.mode} · ${message.settings.width} × ${message.settings.height} · ${(message.settings.frames / 24).toFixed(1)}s` : "Model decision";
      const description = document.createElement("p"); description.textContent = [message.reason, message.warning, message.elapsedMs ? `Completed in ${(message.elapsedMs / 1000).toFixed(1)} seconds` : "", message.settings ? `Seed: ${message.settings.seed} · ${message.settings.steps} steps · ${message.settings.preset}` : "", message.video ? message.prompt : ""].filter(Boolean).join("\n\n"); details.append(summary, description); node.append(details);
    }
  }
  elements.messages.append(node);
}
function renderProgress(chat) {
  if (activeChat() !== chat || !chat.job) return;
  let node = elements.messages.querySelector(".request-progress");
  if (!node) { node = document.createElement("div"); node.className = "request-progress"; node.setAttribute("role", "status"); elements.messages.append(node); }
  node.replaceChildren(); const stage = document.createElement("strong"); stage.textContent = chat.job.stage;
  const heading = document.createElement("div"); heading.className = "progress-heading";
  const orb = document.createElement("span"); orb.className = "thinking-orb"; orb.setAttribute("aria-hidden", "true"); orb.innerHTML = "<span></span><span></span>";
  heading.append(orb, stage);
  const meta = document.createElement("span"); meta.textContent = `${Math.floor((Date.now() - chat.job.createdAt) / 1000)}s${chat.job.reason ? ` · ${chat.job.reason}` : ""}`; node.append(heading, meta);
  if (chat.job.taskPlan) {
    const list = document.createElement("ol"); list.className = "task-plan";
    for (const task of chat.job.taskPlan) {
      const item = document.createElement("li");
      const { model, quality, seconds, frame } = task.videoOptions || {};
      const preset = [...elements.videoQuality.options].find((option) => option.value === quality)?.textContent;
      item.dataset.status = task.status;
      item.textContent = [task.tool, task.imageOptions?.model && modelLabel(task.imageOptions.model), model && modelLabel(model), preset, seconds && `${seconds}s`, frame === "source" ? "match reference" : frame, task.status].filter(Boolean).join(" · ");
      list.append(item);
    }
    node.append(list);
  }
  if (chat.job.previewImage) { const image = document.createElement("img"); image.src = chat.job.previewImage; image.alt = "First frame"; node.append(image); }
  setStatus("busy", chat.job.status === "queued" ? "Queued" : "Working", chat.job.stage); updateComposer();
}
function renderHistory() {
  const query = elements.historySearch.value.trim().toLowerCase(); elements.historyCount.textContent = state.chats.length; elements.conversationList.replaceChildren();
  for (const chat of [...state.chats].sort((a, b) => b.updatedAt - a.updatedAt).filter((item) => item.title.toLowerCase().includes(query))) {
    const button = document.createElement("button"); button.type = "button"; button.title = chat.title; button.className = `conversation-item${chat.id === state.activeChatId ? " active" : ""}`; button.setAttribute("aria-current", chat.id === state.activeChatId ? "page" : "false");
    const title = document.createElement("span"); title.className = "conversation-name"; title.textContent = chat.title;
    const meta = document.createElement("span"); meta.className = "conversation-model"; meta.textContent = `${modelLabel(chat.model)}${chat.titleStatus === "pending" ? " · naming" : chat.job ? " · working" : ""}`;
    button.append(title, meta); button.addEventListener("click", () => switchChat(chat.id)); elements.conversationList.append(button);
  }
}
function switchChat(id, preserveVoice = false) {
  if (!preserveVoice) voiceController?.close();
  activeChat().draft = elements.messageInput.value; state.activeChatId = id; pendingAttachments.length = 0; setSidebar(false);
  syncControlsFromChat(); renderAttachments(); saveState(); render(); updateProviderHelp();
}
function syncControlsFromChat() {
  const chat = activeChat(); elements.model.value = chat.model; elements.provider.value = chat.provider; elements.messageInput.value = chat.draft || "";
  elements.webMode.value = chat.webMode || "auto";
  const settings = chat.generation || {}; elements.imageSize.value = settings.imageSize || "1024x1024";
  elements.videoSize.value = settings.aspect === "source" || !settings.aspect ? "source" : `${settings.width}x${settings.height}`;
  elements.videoLength.value = String(settings.frames || 49); elements.videoQuality.value = settings.quality || "balanced";
  elements.videoSeed.value = settings.seed ?? ""; elements.enhancePrompt.checked = settings.enhance === true; elements.negativePrompt.value = settings.negativePrompt || "";
}
function generationSettings() {
  const [width, height] = elements.videoSize.value === "source" ? [832, 480] : elements.videoSize.value.split("x").map(Number);
  const [imageWidth, imageHeight] = elements.imageSize.value.split("x").map(Number);
  return { webMode: elements.webMode.value, width, height, aspect: elements.videoSize.value === "source" ? "source" : "fixed", frames: Number(elements.videoLength.value), quality: elements.videoQuality.value, seed: elements.videoSeed.value, enhance: elements.enhancePrompt.checked, negativePrompt: elements.negativePrompt.value, imageWidth, imageHeight, imageSize: elements.imageSize.value };
}
function updateComposer() {
  const chat = activeChat(); const busy = Boolean(chat.job || submitting.has(chat.id)); const image = ["flux.1-schnell", "qwen-image-2.1", "z-image-turbo"].includes(chat.model); const video = isVideoModel(chat.model);
  elements.imageSizeControl.hidden = !image && chat.model !== "auto"; elements.generationOptions.hidden = !video && chat.model !== "auto";
  elements.webControl.hidden = image || video || chat.provider === "demo"; elements.webMode.disabled = busy;
  const textOnlyVideo = chat.model === "kandinsky-5-lite";
  const needsReference = chat.model === "wan2.2-i2v-14b" && !pendingAttachments.some((file) => file.preview);
  elements.videoModeBadge.textContent = video ? chat.model === "wan2.2-i2v-14b" || !textOnlyVideo && pendingAttachments.some((file) => file.preview) ? "Image to video" : "Text to video" : "";
  elements.composerModel.textContent = modelLabel(chat.model); elements.messageInput.placeholder = image ? "Describe an image..." : video ? "Describe the motion or scene..." : "Message SimoAI...";
  elements.sendLabel.textContent = image || video ? "Generate" : "Send"; elements.sendButton.disabled = busy || processingFiles > 0 || needsReference || videoAvailability.get(chat.model) === false; elements.sendButton.hidden = busy;
  elements.stopButton.hidden = !busy; elements.stopButton.disabled = !chat.job?.id; elements.provider.disabled = busy || chat.model === "auto" || chat.model.startsWith("qwen3-coder"); elements.model.disabled = busy;
  elements.attachButton.hidden = image || textOnlyVideo; elements.attachButton.disabled = busy; elements.fileInput.disabled = busy || image || textOnlyVideo;
  elements.fileInput.accept = video ? "image/png,image/jpeg,image/webp" : "image/png,image/jpeg,image/webp,.txt,.md,.json,.csv,.js,.ts,.html,.css,.pdf,.py,.jsx,.tsx,.rs,.go,.java,.c,.cpp";
  elements.dropHint.hidden = image || textOnlyVideo; elements.dropHint.lastChild.textContent = video ? " One reference image" : " Files, images, PDFs";
  for (const input of elements.generationOptions.querySelectorAll("input, select")) input.disabled = busy; elements.imageSize.disabled = busy;
}
async function updateProviderHelp() {
  const chat = activeChat(); const selectedModel = chat.model;
  const selectedProvider = chat.provider;
  if (chat.job) return renderProgress(chat);
  try {
    if (specialistVideoModels.includes(selectedModel)) {
      const response = await fetch(`/api/video/status?model=${encodeURIComponent(selectedModel)}`);
      const status = await response.json();
      if (!response.ok) throw new Error(status.error || "Video model status is unavailable.");
      if (activeChat() !== chat || chat.model !== selectedModel || chat.job) return;
      videoAvailability.set(selectedModel, status.ready);
      if (status.ready) {
        setStatus("ready", "Ready", status.requiresImage ? "Attach one reference image." : modelLabel(selectedModel));
        elements.modelAvailability.textContent = selectedModel === "ltx-2.3" ? "22B · Q4_K_S · 8 steps · audio" : selectedModel === "wan2.2-i2v-14b" ? "14B experts · NVFP4 · 4 steps" : "2B · 16 steps · text to video";
      } else if (status.downloading || status.queued) {
        setStatus("busy", status.queued ? "Download queued" : "Installing model", status.queued ? "Waiting for the active model downloads." : "Downloading and verifying local model files.");
        elements.modelAvailability.textContent = status.queued ? "Queued" : `${(status.downloadedBytes / 1e9).toFixed(1)} / ${(status.totalBytes / 1e9).toFixed(1)} GB`;
      } else {
        setStatus(status.starting ? "busy" : "error", status.starting ? "Starting ComfyUI" : !status.connected ? "ComfyUI unavailable" : status.missingNodes?.length ? "Restart ComfyUI" : "Model files needed", status.error || (status.missingNodes?.length ? status.missingNodes.join(", ") : status.missing?.map((item) => item.file).join(", ")) || "Model service is starting.");
        elements.modelAvailability.textContent = status.installationErrors?.map((entry) => entry.error).join("; ") || "";
      }
      updateComposer(); return;
    }
    if (selectedModel === "qwen3-coder-next:80b-q3_k_m") {
      const response = await fetch("/api/coder-next/status"); const status = await response.json();
      if (activeChat() !== chat || chat.model !== selectedModel || chat.job) return;
      const downloaded = status.downloaded;
      if (!downloaded && status.assembling) {
        setStatus("busy", "Assembling model", "All download segments are in; SimoAI is verifying the file before import.");
        elements.modelAvailability.textContent = "Finalizing Q3_K_M weights";
      } else if (!downloaded) {
        const percent = Math.min(99, Math.floor((status.downloadBytes || 0) / status.modelBytes * 100));
        setStatus("busy", "Downloading model", `${percent}% · about 38 GB. SimoAI will enable it when the download finishes.`);
        elements.modelAvailability.textContent = `Downloaded ${(status.downloadBytes / 1e9).toFixed(1)} / 38.3 GB`;
      } else if (!status.runtimeAvailable) {
        setStatus("error", "Ollama offline", "Start SimoAI's local Ollama service before using this model.");
        elements.modelAvailability.textContent = "Local Ollama connection unavailable";
      } else if (status.importing) {
        const percent = status.importTotal ? Math.floor(status.importCompleted / status.importTotal * 100) : 0;
        setStatus("busy", "Preparing model", `${status.importStage || "Importing into Ollama"}${percent ? ` · ${percent}%` : ""}`);
        elements.modelAvailability.textContent = "The first use imports the model into Ollama's local model store";
      } else if (!status.installed) {
        setStatus("ready", "Ready to import", "First use imports the local GGUF into Ollama; this can take several minutes.");
        elements.modelAvailability.textContent = "80B-A3B · Q3_K_M · 38.3 GB · 8K context · Ollama manages CPU/GPU placement";
      } else {
        setStatus("ready", "Ready", "Local Ollama model · 8K context");
        elements.modelAvailability.textContent = "80B-A3B · Q3_K_M · shared CPU/GPU memory";
      }
      if (status.installed && status.blockedReason) {
        setStatus("error", "Not enough memory", status.blockedReason);
        elements.modelAvailability.textContent = "Installed locally, but this SimoAI Ollama setup cannot load it on this PC.";
      }
      return;
    }
    if (["flux.1-schnell", "qwen-image-2.1", "z-image-turbo", "wan2.2-ti2v-5b", "ltx-2.5"].includes(selectedModel)) {
      const statusUrl = selectedModel === "flux.1-schnell" ? "/api/flux/status" : selectedModel === "z-image-turbo" ? "/api/z-image/status" : selectedModel === "qwen-image-2.1" ? "/api/qwen-image/status" : selectedModel === "ltx-2.5" ? "/api/ltx/status" : "/api/wan/status";
      const response = await fetch(statusUrl); const status = await response.json();
      if (activeChat() !== chat || chat.model !== selectedModel || chat.job) return;
      if (!status.connected) {
        const runtime = await (await fetch("/api/runtime")).json();
        if (activeChat() !== chat || chat.model !== selectedModel || chat.job) return;
        if (runtime.starting) { setStatus("busy", "Starting ComfyUI", "The local model service is starting on port 8188."); elements.modelAvailability.textContent = ""; return; }
      }
      setStatus(status.ready ? "ready" : "error", status.ready ? "Ready" : !status.connected ? "ComfyUI offline" : "Model files needed", status.ready ? modelLabel(selectedModel) : !status.connected ? "Start ComfyUI on port 8188." : status.missing?.map((item) => item.file).join(", ") || status.missingNodes?.join(", ") || "Update ComfyUI.");
      elements.modelAvailability.textContent = status.ready && selectedModel === "ltx-2.5" ? "Distilled 22B · two-pass upscaling · local generation" : ""; return;
    }
    if (chat.provider !== "ollama") { setStatus("ready", "Ready", chat.provider === "demo" ? "Demo mode" : "OpenAI-compatible API"); elements.modelAvailability.textContent = ""; return; }
    const response = await fetch("/api/models"); const status = await response.json();
    if (activeChat() !== chat || chat.model !== selectedModel || chat.provider !== selectedProvider || chat.job) return;
    const requested = selectedModel === "auto" ? status.router : selectedModel;
    const installed = status.models.some((item) => item.name === requested || (requested.endsWith(":30b") && item.name === requested.replace(":30b", ":latest")));
    setStatus(installed ? "ready" : "error", !status.connected ? "Ollama offline" : installed ? "Ready" : "Model not installed", installed ? selectedModel === "auto" ? "Qwen3 14B router" : modelLabel(selectedModel) : !status.connected ? "Start Ollama on this PC." : `Install with ollama pull ${requested}`);
    elements.modelAvailability.textContent = selectedModel === "qwen3-coder:30b" ? "30B · 8K output · 16K context · GPU + RAM" : selectedModel === "auto" ? "Router: Qwen3 14B · local video specialists" : installed ? "Installed locally" : "Not installed";
  } catch (error) { if (activeChat() === chat && !chat.job) setStatus("error", "Connection unavailable", error.message); }
}
async function animateImage(reference) {
  const chat = activeChat(); if (chat.job) return;
  try {
    const response = await fetch(mediaUrl(reference)); if (!response.ok) throw new Error("Could not load the reference image."); const blob = await response.blob();
    if (activeChat() !== chat) return;
    if (chat.model !== "auto") {
      chat.model = "ltx-2.3"; chat.provider = "ollama"; syncControlsFromChat(); render();
    }
    await addFiles([new File([blob], "Reference image.png", { type: blob.type })]);
    elements.messageInput.value = "Animate the attached image with a gentle camera push-in and subtle natural motion. Preserve the scene and lighting."; elements.generationOptions.open = true; elements.messageInput.focus(); saveState(); updateProviderHelp();
  } catch (error) { setStatus("error", "Reference unavailable", error.message); }
}
async function addFiles(fileList) {
  const chat = activeChat(); if (chat.job || ["flux.1-schnell", "qwen-image-2.1", "z-image-turbo"].includes(chat.model)) return;
  if (chat.model === "kandinsky-5-lite") { setStatus("error", "Text-to-video model", "Select LTX-2.3 or Wan 14B to animate an image."); return; }
  const files = [...fileList]; processingFiles++; updateComposer();
  try {
    for (const file of files) {
      if (activeChat() !== chat) break;
      if (pendingAttachments.length >= (isVideoModel(chat.model) ? 1 : 5)) { setStatus("error", "Attachment limit", "Remove an attachment before adding another."); break; }
      if (file.size > 10 * 1024 * 1024) { setStatus("error", "Attachment too large", `${file.name} is larger than 10 MB.`); continue; }
      const attachment = { name: file.name, type: file.type || "application/octet-stream", preview: "", promptText: `[Attached file: ${file.name}]` };
      if (/^image\/(png|jpeg|webp)$/.test(file.type)) {
        attachment.preview = await readAsDataUrl(file); const image = new Image(); image.src = attachment.preview; await image.decode();
        attachment.width = image.naturalWidth; attachment.height = image.naturalHeight; attachment.promptText = `[Attached image: ${file.name}]`;
      } else if (isVideoModel(chat.model)) { setStatus("error", "Image required", "Use a PNG, JPEG or WebP reference."); continue; }
      else if (file.type === "application/pdf" || /\.pdf$/i.test(file.name)) {
        setStatus("busy", "Reading PDF", file.name); const extracted = await extractPdfText(file); attachment.pages = extracted.pageImages; attachment.scanned = !extracted.text;
        attachment.promptText = `[PDF document: ${file.name}; ${extracted.pages} pages; first ${extracted.pageImages.length} pages available to vision models.]\n${extracted.text || "Scanned PDF: read the attached page images. State which pages were read."}${extracted.truncated ? "\n[Text shortened.]" : ""}`;
      } else if (file.type.startsWith("text/") || /\.(txt|md|json|csv|js|ts|html|css|py|jsx|tsx|rs|go|java|c|cpp)$/i.test(file.name)) {
        const text = await file.text(); attachment.promptText += `\n${text.slice(0, 18000)}${text.length > 18000 ? "\n[File shortened.]" : ""}`;
      } else { setStatus("error", "Unsupported file", "Use an image, PDF or text/code file."); continue; }
      if (activeChat() !== chat) break; pendingAttachments.push(attachment);
    }
  } catch (error) { setStatus("error", "Attachment could not be read", error.message); }
  finally { processingFiles--; renderAttachments(); updateComposer(); }
}
async function extractPdfText(file) {
  const pdf = await pdfjsLib.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
  try {
    const texts = []; let total = 0;
    for (let number = 1; number <= Math.min(pdf.numPages, 50) && total < 50000; number++) {
      const page = await pdf.getPage(number); const content = await page.getTextContent(); const text = content.items.map((item) => item.str || "").join(" ").replace(/\s+/g, " ").trim();
      if (text) texts.push(`[Page ${number}] ${text}`); total += text.length;
    }
    const pages = [];
    for (let number = 1; number <= Math.min(pdf.numPages, 5); number++) {
      const page = await pdf.getPage(number); const base = page.getViewport({ scale: 1 }); const viewport = page.getViewport({ scale: Math.min(1.6, 1200 / base.width, 1600 / base.height) });
      const canvas = document.createElement("canvas"); canvas.width = Math.ceil(viewport.width); canvas.height = Math.ceil(viewport.height);
      await page.render({ canvasContext: canvas.getContext("2d"), viewport }).promise; pages.push(canvas.toDataURL("image/jpeg", 0.76));
    }
    return { text: texts.join("\n\n").slice(0, 50000), pages: pdf.numPages, pageImages: pages, truncated: total > 50000 || pdf.numPages > 50 };
  } finally { await pdf.destroy(); }
}
function renderAttachments() {
  elements.attachmentTray.replaceChildren();
  for (const [index, attachment] of pendingAttachments.entries()) {
    const chip = document.createElement("div"); chip.className = "attachment";
    if (attachment.preview) { const image = document.createElement("img"); image.src = attachment.preview; image.alt = ""; chip.append(image); }
    const name = document.createElement("span"); name.className = "attachment-name"; name.textContent = attachment.name;
    chip.append(name, actionButton("x", `Remove ${attachment.name}`, () => { pendingAttachments.splice(index, 1); renderAttachments(); updateComposer(); })); elements.attachmentTray.append(chip);
  }
  updateComposer(); icons();
}
function actionButton(icon, title, callback) {
  const button = document.createElement("button"); button.type = "button"; button.className = "icon-button"; button.title = title; button.setAttribute("aria-label", title);
  button.innerHTML = `<i data-lucide="${icon}" aria-hidden="true"></i>`; button.addEventListener("click", callback); return button;
}
function icons() { globalThis.lucide?.createIcons(); }
async function copyText(text) { try { await navigator.clipboard.writeText(text); setStatus("ready", "Copied", "Copied to clipboard."); } catch { setStatus("error", "Copy failed", "Clipboard permission is unavailable."); } }
function download(blob, filename) { const url = URL.createObjectURL(blob); const link = document.createElement("a"); link.href = url; link.download = filename; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); }
function readAsDataUrl(file) { return new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.onerror = () => reject(new Error("Could not read file.")); reader.readAsDataURL(file); }); }
function setStatus(type, label, help) { elements.statusDot.className = `status-dot ${type}`; elements.statusLabel.textContent = label; elements.statusHelp.textContent = help; }
function getVoiceChat(profile) {
  let chat = state.chats.find((item) => item.voiceProfileId === profile.id);
  if (!chat) {
    chat = { ...makeConversation("ollama", profile.model), voiceProfileId: profile.id, title: profile.name, webMode: profile.webMode || "auto" };
    state.chats.unshift(chat);
  }
  return chat;
}
async function sendDesktopProfile(profile, open = false) {
  if (!profile) return;
  const chat = state.chats.find((item) => item.voiceProfileId === profile.id);
  const messages = chat?.messages.filter((entry) => !entry.error).slice(-12).map(({ role, content, desktopId }) => ({
    role, content: String(content || "").slice(0, 2000), desktopId
  }));
  const request = fetch("/api/companion/" + (open ? "open" : "profile"), {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ profile, messages, motion: state.motion !== false && !matchMedia("(prefers-reduced-motion: reduce)").matches })
  });
  return open ? request : request.catch(() => {});
}
async function syncDesktopInbox() {
  if (desktopInboxPending) return;
  desktopInboxPending = true;
  try {
    const query = new URLSearchParams({ after: state.desktopCursor || "" });
    const response = await fetch("/api/companion/inbox?" + query);
    if (!response.ok) return;
    const { messages, active } = await response.json();
    const wasActive = desktopVoiceActive;
    desktopVoiceActive = active;
    if (messages.length) {
      const ids = new Set(state.chats.flatMap((chat) => chat.messages.map((message) => message.desktopId).filter(Boolean)));
      const changedChats = new Set();
      state.desktopCursor = messages.at(-1).desktopId;
      for (const message of messages) {
        if (ids.has(message.desktopId)) continue;
        const profile = state.voiceProfiles.find((item) => item.id === message.characterId) ||
          { id: message.characterId, name: message.characterName, model: message.model };
        const chat = getVoiceChat(profile);
        chat.messages.push(message);
        chat.updatedAt = Math.max(chat.updatedAt, message.createdAt);
        if (message.role === "user") titleManager.begin(chat);
        changedChats.add(chat);
      }
      saveState();
      if (changedChats.has(activeChat())) render(); else renderHistory();
    }
    if (!active && (wasActive || messages.length)) setTimeout(() => titleManager.resume(), 500);
  } catch {
    // A stopped or older local server has no new desktop messages.
  } finally { desktopInboxPending = false; }
}
function activeChat() { return state.chats.find((chat) => chat.id === state.activeChatId) || state.chats[0]; }
function makeConversation(provider, model) { return { id: crypto.randomUUID(), title: "New chat", provider, model, webMode: "auto", messages: [], updatedAt: Date.now() }; }
function makeTitle(text) { return text.replace(/\s+/g, " ").trim().slice(0, 42) || "New chat"; }
function modelLabel(model) { return ({ auto: "Auto · Qwen3 router", "qwen3:14b": "Qwen3 14B", "gemma3:12b": "Gemma 3 12B", "qwen3-coder:30b": "Qwen3-Coder 30B", "qwen3-coder-next:80b-q3_k_m": "Qwen3-Coder-Next 80B · Q3_K_M", "z-image-turbo": "Z-Image Turbo", "gemma4:12b": "Gemma 4 12B", "qwen-image-2.1": "Qwen-Image 2.1", "flux.1-schnell": "FLUX.1 Schnell", "ltx-2.3": "LTX-2.3 Distilled", "wan2.2-i2v-14b": "Wan 14B LightX2V", "kandinsky-5-lite": "Kandinsky 5 Lite", "ltx-2.5": "LTX-2.5", "wan2.2-ti2v-5b": "Wan 2.2 5B" })[model] || model; }

async function openDatabase() {
  try { return await new Promise((resolve, reject) => { const request = indexedDB.open("simoai", 1); request.onupgradeneeded = () => request.result.createObjectStore("settings"); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); }); } catch { return null; }
}
async function loadState() {
  const fallback = { assistantName: "SimoAI", personality: "Helpful, clear, beginner-friendly, and encouraging.", chats: [], activeChatId: "" }; let stored;
  try {
    if (db) stored = await new Promise((resolve, reject) => { const request = db.transaction("settings").objectStore("settings").get("state"); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
    stored ||= JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}");
  } catch { stored = {}; }
  const loaded = { ...fallback, ...stored };
  loaded.voiceProfiles = normalizeVoiceProfiles(stored.voiceProfiles);
  if (!Array.isArray(loaded.chats) || !loaded.chats.length) {
    const chat = makeConversation(stored.provider || "ollama", stored.model || "auto"); chat.messages = Array.isArray(stored.messages) ? stored.messages : []; loaded.chats = [chat];
  }
  for (const chat of loaded.chats) {
    chat.messages ||= [];
    if (!["off", "auto", "always"].includes(chat.webMode)) chat.webMode = "auto";
    if (chat.model === "ltx-2.5") chat.model = "ltx-2.3";
    if (chat.model === "qwen3-coder-next:80b-q3_k_m") chat.model = "qwen3-coder:30b";
    if (chat.job && !chat.job.id) delete chat.job;
  }
  if (!loaded.chats.some((chat) => chat.id === loaded.activeChatId)) loaded.activeChatId = loaded.chats[0].id;
  return loaded;
}
function saveState() {
  try {
    if (db) {
      const transaction = db.transaction("settings", "readwrite"); transaction.objectStore("settings").put(structuredClone(state), "state");
      transaction.onerror = () => setStatus("error", "History could not be saved", "Browser storage is full. Export important conversations.");
    } else localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch { setStatus("error", "History could not be saved", "Export important conversations."); }
}
