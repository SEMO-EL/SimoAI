export function setupMemory(getChats) {
  const dialog = document.createElement("dialog");
  dialog.className = "memory-dialog";
  dialog.innerHTML = `<div class="memory-heading"><div><p class="eyebrow">Local intelligence</p><h2>Memory</h2></div><button type="button" data-close aria-label="Close memory">✕</button></div>
    <p>SimoAI searches saved excerpts across conversations using Qwen Embedding and Reranker. Saved on this PC. Relevant excerpts are included in requests to the model you select.</p>
    <label class="memory-toggle"><input type="checkbox" data-enabled> Remember new messages and use saved memories</label>
    <p data-status role="status"></p>
    <form><label>Something you want SimoAI to remember<textarea data-text maxlength="24000" rows="3" placeholder="For example: I prefer explanations in French with simple examples." required></textarea></label><button type="submit">Save memory</button></form>
    <button type="button" data-import>Import existing chats</button><p class="memory-hint">Imports your messages and extracted document text. Questions remain historical excerpts, rather than personal facts. You can delete any excerpt below.</p>
    <input data-filter type="search" placeholder="Filter saved excerpts" aria-label="Filter saved excerpts"><div data-records></div>`;
  document.body.append(dialog);
  const $ = selector => dialog.querySelector(selector);
  let records = [], busy = false;
  async function api(path = "", method = "GET", body) {
    const response = await fetch(`/api/memory${path}`, { method, headers: { "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Memory request failed.");
    return result;
  }
  function render() {
    const query = $("[data-filter]").value.toLowerCase();
    $("[data-records]").replaceChildren();
    for (const record of [...records].reverse().filter(record => `${record.title} ${record.text}`.toLowerCase().includes(query))) {
      const item = document.createElement("article"), title = document.createElement("strong"), text = document.createElement("p"), meta = document.createElement("small"), remove = document.createElement("button");
      title.textContent = record.title; text.textContent = record.text; meta.textContent = `${record.source === "manual" ? "Saved by you" : "Conversation excerpt"} · ${new Date(record.createdAt).toLocaleDateString()}`;
      remove.type = "button"; remove.textContent = "Delete";
      remove.addEventListener("click", () => run(async () => { await api(`/${record.id}`, "DELETE"); await refresh(); }));
      item.append(title, text, meta, remove); $("[data-records]").append(item);
    }
  }
  async function refresh() {
    const status = await api(); records = status.records;
    $("[data-enabled]").checked = status.enabled;
    $("[data-status]").textContent = status.error ? `Memory needs attention: ${status.error}` : !status.installed ? "Models are still installing." : `${records.length} saved excerpts · CPU processing · models unload after one minute idle`;
    render();
  }
  async function run(work) {
    if (busy) return;
    busy = true; dialog.setAttribute("aria-busy", "true");
    for (const button of dialog.querySelectorAll("button:not([data-close])")) button.disabled = true;
    try { await work(); } catch (error) { $("[data-status]").textContent = error.message; }
    finally { busy = false; dialog.removeAttribute("aria-busy"); for (const button of dialog.querySelectorAll("button")) button.disabled = false; }
  }
  document.getElementById("openMemory").addEventListener("click", () => { dialog.showModal(); void run(refresh); });
  $("[data-close]").addEventListener("click", () => dialog.close());
  $("[data-filter]").addEventListener("input", render);
  $("[data-enabled]").addEventListener("change", () => run(async () => { await api("/settings", "POST", { enabled: $("[data-enabled]").checked }); await refresh(); }));
  $("form").addEventListener("submit", event => { event.preventDefault(); void run(async () => {
    $("[data-status]").textContent = "Embedding your memory…";
    await api("", "POST", { text: $("[data-text]").value, title: "Saved by you", source: "manual" });
    $("[data-text]").value = ""; await refresh();
  }); });
  $("[data-import]").addEventListener("click", () => run(async () => {
    const chats = getChats(); let done = 0;
    for (const chat of chats) for (const message of chat.messages || []) {
      if (message.role !== "user" || !message.content || message.error) continue;
      $("[data-status]").textContent = `Importing messages… ${++done}`;
      await api("", "POST", { text: message.content.slice(0,24000), title: chat.title || "Imported conversation", source: `chat:${chat.id}`, role: "user" });
    }
    await refresh();
  }));
}
