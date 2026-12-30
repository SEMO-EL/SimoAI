export function createTitleManager({ getChats, voiceActive, changed }) {
  const watching = new Set();
  const present = (chat) => getChats().includes(chat);
  function begin(chat) {
    if (chat.titleStatus || chat.messages.filter((message) => message.role === "user").length !== 1) return;
    const first = chat.messages.find((message) => message.role === "user");
    chat.title = (first.prompt || first.content).replace(/\s+/g, " ").trim().slice(0, 42) || "New chat";
    chat.titleStatus = "pending";
    changed(chat);
  }
  async function watch(chat) {
    try {
      while (present(chat) && chat.titleStatus === "pending") {
        const response = await fetch("/api/jobs/" + chat.titleJobId);
        if (!response.ok) throw new Error("Title request unavailable");
        const job = await response.json();
        if (!present(chat) || chat.titleStatus !== "pending") break;
        if (job.status === "complete") {
          if (!job.result?.title) throw new Error("Title unavailable");
          chat.title = String(job.result.title).slice(0, 64); chat.titleModel = job.result.model; chat.titleStatus = "auto";
          break;
        }
        if (["error", "cancelled"].includes(job.status)) throw new Error("Title unavailable");
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    } catch { if (present(chat) && chat.titleStatus === "pending") chat.titleStatus = "fallback"; }
    finally { watching.delete(chat.id); delete chat.titleJobId; if (present(chat)) changed(chat); }
  }
  async function request(chat) {
    if (!present(chat) || chat.titleStatus !== "pending" || watching.has(chat.id) || voiceActive()) return;
    watching.add(chat.id);
    if (chat.titleJobId) { void watch(chat); return; }
    try {
      const first = chat.messages.find((message) => message.role === "user");
      const response = await fetch("/api/titles", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ firstMessage: (first.prompt || first.content).slice(0, 3000) }) });
      if (!response.ok) throw new Error("Title request unavailable");
      const job = await response.json();
      if (!present(chat) || chat.titleStatus !== "pending") { await fetch("/api/jobs/" + job.id, { method: "DELETE" }); watching.delete(chat.id); return; }
      chat.titleJobId = job.id; changed(chat); void watch(chat);
    } catch { watching.delete(chat.id); if (present(chat) && chat.titleStatus === "pending") { chat.titleStatus = "fallback"; changed(chat); } }
  }
  function manual(chat) {
    chat.titleStatus = "manual";
    if (chat.titleJobId) void fetch("/api/jobs/" + chat.titleJobId, { method: "DELETE" }).catch(() => {});
  }
  function resume() { for (const chat of getChats()) if (chat.titleStatus === "pending") void request(chat); }
  return { begin, request, manual, resume };
}
