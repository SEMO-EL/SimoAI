// The recorded demo for GitHub Pages. It stands in for src/server.js: every "/api/…" request the
// interface makes is answered from results.js, so no model runs and nothing leaves the browser.
(() => {
  const saved = window.simoResults, base = new URL(".", document.currentScript.src).pathname;
  const nativeFetch = window.fetch.bind(window), jobs = new Map(), copy = (value) => structuredClone(value);
  const media = (item) => { for (const key of ["image", "video", "model", "program"]) if (item[key]?.startsWith("media/")) item[key] = base + item[key]; return item; };
  const NOT_RECORDED = "This is a recorded demo, so no AI is running to answer that. Try one of the recorded requests.";
  const same = (a, b) => a.trim().replace(/\s+/g, " ") === b.trim().replace(/\s+/g, " ");

  const requests = copy(saved.requests), objects = copy(saved.objects).map(media);
  for (const request of requests) for (const output of request.outputs || []) media(output.result);
  window.simoDemo = {
    examples: requests.map(({ prompt, title }) => [prompt, title]),
    exportUrl(project) {
      if (project.id !== saved.studio.project.id || project.revision !== saved.studio.project.revision) throw new Error("Only the recorded study planner can be exported in this demo.");
      return `${base}media/focus-desk.zip`;
    }
  };

  // Jobs: a list of moments, played back faster than the real wait.
  function play(moments, finish) {
    const id = crypto.randomUUID(), createdAt = Date.now(); let at = 0;
    const timed = moments.map((moment) => { const start = at; at += moment.ms; return { ...moment, start }; });
    jobs.set(id, () => {
      const elapsed = Date.now() - createdAt;
      if (elapsed >= at) return { id, status: "complete", createdAt, stage: "Complete", result: copy(finish) };
      const { stage, extra } = timed.findLast((moment) => moment.start <= elapsed);
      return { id, status: "running", createdAt, stage, ...copy(extra || {}) };
    });
    return jobs.get(id)();
  }
  function playRequest(request) {
    if (!request.outputs) return play(request.steps.map((stage) => ({ stage, ms: 4000 })), request.result);
    const plan = (done) => ({ reason: request.reason, outputs: request.outputs.slice(0, done),
      taskPlan: request.outputs.map(({ id, tool }, index) => ({ id, tool, status: index < done ? "complete" : index === done ? "running" : "pending" })) });
    const moments = request.steps.map((stage, index) => ({ stage, ms: 1800, extra: index ? plan(0) : undefined }));
    if (request.steps.length === 1) request.outputs.forEach(({ tool }, index) => moments.push({ stage: `Working on ${tool}`, ms: 3000, extra: plan(index) }));
    return play(moments, { outputs: request.outputs });
  }

  // Build Studio: the recorded project, plus anything the visitor makes, kept in this tab only.
  // SimoAI cut the saved request off mid-word, so the demo shows it up to its last full sentence.
  const note = saved.studio.project.versions.at(-1).note, studioRequest = note.slice(0, note.lastIndexOf(".") + 1);
  const projects = new Map([[saved.studio.project.id, copy(saved.studio.project)]]);
  function saveProject({ id = crypto.randomUUID(), title, files, entry, note }) {
    const versions = projects.get(id)?.versions || [], revision = (versions.at(-1)?.revision || 0) + 1, date = new Date().toISOString();
    const project = { id, title, revision, updatedAt: Date.now(), versions: [...versions, { revision, date, note, files, entry, diagnostics: [] }].slice(-30) };
    projects.set(id, project); return copy(project);
  }
  // The same assembly as previewDocument() in src/studio.js, using the browser's own parser.
  function preview({ files, entry, token }) {
    const doc = new DOMParser().parseFromString(files[entry], "text/html"), file = (ref) => files[(ref || "").replace(/^\.\//, "")];
    doc.querySelectorAll("base,iframe,object,embed,meta[http-equiv]").forEach((node) => node.remove());
    for (const link of doc.querySelectorAll('link[rel="stylesheet"]')) { const style = doc.createElement("style"); style.textContent = file(link.getAttribute("href")) ?? ""; link.replaceWith(style); }
    for (const script of doc.querySelectorAll("script[src]")) {
      const later = script.hasAttribute("defer") || script.hasAttribute("async"); script.textContent = (file(script.getAttribute("src")) ?? "").replace(/<\/script/gi, "<\\/script");
      for (const name of ["src", "defer", "async"]) script.removeAttribute(name);
      if (later) doc.body.append(script);
    }
    for (const image of doc.querySelectorAll("img[src]")) {
      const ref = image.getAttribute("src"), svg = ref.endsWith(".svg") && file(ref);
      if (svg) image.setAttribute("src", `data:image/svg+xml,${encodeURIComponent(svg)}`); else if (!/^data:image\//i.test(ref)) image.removeAttribute("src");
    }
    const policy = doc.createElement("meta"), bridge = doc.createElement("script"); policy.httpEquiv = "Content-Security-Policy";
    policy.content = "default-src 'none'; script-src 'unsafe-inline' blob:; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; base-uri 'none'; form-action 'none'";
    bridge.textContent = `(()=>{const send=(type,detail)=>parent.postMessage({studio:${JSON.stringify(token)},type,detail},'*');addEventListener('error',e=>send('error',String(e.message)));addEventListener('unhandledrejection',e=>send('error',String(e.reason)));addEventListener('DOMContentLoaded',()=>send('ready',document.title));addEventListener('click',e=>{const a=e.target.closest?.('a');if(a&&!a.getAttribute('href')?.startsWith('#'))e.preventDefault()},true);addEventListener('submit',e=>e.preventDefault(),true)})()`;
    doc.head.prepend(policy, bridge);
    return `<!doctype html>\n${doc.documentElement.outerHTML}`;
  }

  const memory = { enabled: true, records: [
    "I prefer short explanations with one example.", "My robotics team meets on Saturday mornings."
  ].map((text, index) => ({ id: `sample-${index}`, text, title: "Sample note", source: "manual", createdAt: "2026-12-30T12:00:00Z" })) };

  const fail = (error, status = 409) => ({ status, body: { error } });
  const ok = (body) => ({ status: 200, body });
  function answer(method, path, body) {
    let match;
    if (path === "/api/jobs" && method === "POST") {
      const last = body.messages?.at(-1), found = requests.find((request) => same(request.prompt, last?.content || "") && request.model === body.model);
      return found ? ok(playRequest(found)) : fail(NOT_RECORDED);
    }
    if ((match = path.match(/^\/api\/jobs\/(.+)$/))) {
      if (method === "DELETE") { jobs.set(match[1], () => ({ id: match[1], status: "cancelled", stage: "Stopped", createdAt: Date.now() })); return ok({}); }
      return ok(jobs.get(match[1])?.() || { id: match[1], status: "error", stage: "Stopped", createdAt: Date.now(), error: "The replay stopped when the page was reloaded. Try the request again." });
    }
    if (path === "/api/models") return ok({ connected: true, router: "qwen3:14b", models: [...document.querySelectorAll("#model option")].map(({ value }) => ({ name: value })) });
    if (path === "/api/companion/inbox") return ok({ messages: [], active: false });
    if (path === "/api/memory" && method === "GET") return ok({ ...copy(memory), installed: true });
    if (path === "/api/memory") { memory.records.push({ id: crypto.randomUUID(), text: body.text, title: body.title, source: body.source, createdAt: new Date().toISOString() }); return ok({ added: 1 }); }
    if (path === "/api/memory/settings") { memory.enabled = body.enabled; return ok({}); }
    if (path === "/api/memory/forget-source") { memory.records = memory.records.filter((record) => record.source !== body.source); return ok({}); }
    if ((match = path.match(/^\/api\/memory\/(.+)$/))) { memory.records = memory.records.filter((record) => record.id !== match[1]); return ok({}); }
    if (path === "/api/3d/status") return ok({ dust: { ready: true }, trellis: { ready: true } });
    if (path === "/api/3d/models") return ok(copy(objects));
    if (path === "/api/3d/generate") {
      const found = body.engine === "dust" && !body.images.length && objects.find((object) => same(object.title, body.prompt));
      return found ? ok(play([{ stage: "Writing the design (replay)", ms: 2500 }, { stage: "Building the object (replay)", ms: 2000 }], found)) : fail(NOT_RECORDED);
    }
    if (path === "/api/studio/preview") return ok({ html: preview(body) });
    if (path === "/api/studio/projects" && method === "GET") return ok([...projects.values()].map(({ id, title, updatedAt }) => ({ id, title, updatedAt })));
    if (path === "/api/studio/projects") return ok(saveProject(body));
    if ((match = path.match(/^\/api\/studio\/projects\/([^/]+)(?:\/(\w+))?$/))) {
      const project = projects.get(match[1]); if (!project) return fail("Project not found.", 404);
      if (!match[2]) return ok(copy(project));
      if (match[2] === "restore") { const version = project.versions.find(({ revision }) => revision === body.revision); return ok(saveProject({ ...project, ...version, id: project.id, note: `Restored version ${version.revision}` })); }
      const { project: recorded, steps, characters, warnings, diagnostics } = saved.studio;
      if (match[2] !== "build" || project.id !== recorded.id || !same(body.instruction, studioRequest)) return fail(NOT_RECORDED);
      projects.set(recorded.id, copy(recorded));
      return ok(play(steps.map((stage, index) => ({ stage, ms: 1800, extra: { studioCharacters: index > 2 ? characters : 0 } })), { project: recorded, warnings, diagnostics }));
    }
    if (path.endsWith("/status")) return ok({ connected: true, ready: true, installed: true });
    return fail("This part needs SimoAI running on a PC.", 503);
  }
  window.fetch = async (input, options = {}) => {
    const url = new URL(input instanceof Request ? input.url : input, location.href);
    if (url.origin !== location.origin || !url.pathname.startsWith("/api/")) return nativeFetch(input, options);
    const { status, body } = answer(options.method || "GET", url.pathname, options.body ? JSON.parse(options.body) : {});
    return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  };

  document.addEventListener("DOMContentLoaded", () => {
    const $ = (selector) => document.querySelector(selector);
    const make = (tag, props = {}, ...children) => { const node = Object.assign(document.createElement(tag), props); node.append(...children); return node; };
    const link = (href, text) => make("a", { href, textContent: text });
    const toast = make("div", { className: "demo-toast", role: "status" });
    document.body.prepend(make("div", { className: "demo-bar", role: "note" },
      make("p", {}, make("strong", { textContent: "Recorded demo." }), " ", make("span", { textContent: "These are real answers saved from my PC, with the waiting shortened. " }), "No AI is running here."),
      link("https://github.com/SEMO-EL/SimoAI", "Code"), link("https://semo-el.github.io/Portfolio_V6/", "Portfolio")));
    document.body.append(toast);
    let timer; const say = (text) => { toast.textContent = text; clearTimeout(timer); timer = setTimeout(() => { toast.textContent = ""; }, 5000); };

    if ($("#chatForm")) {
      const run = (title) => {
        const request = requests.find((item) => item.title === title), model = $("#model"), input = $("#messageInput");
        if ($(".request-progress")) return say("Wait for this answer to finish first.");
        if (!$(".empty-state")) $("#newChat").click();
        if (model.value !== request.model) { model.value = request.model; model.dispatchEvent(new Event("change", { bubbles: true })); }
        input.value = request.prompt; input.dispatchEvent(new Event("input", { bubbles: true })); $("#chatForm").requestSubmit();
      };
      $(".composer-box").before(make("div", { className: "demo-chips", role: "group", ariaLabel: "Recorded requests" },
        ...requests.map(({ title }) => make("button", { type: "button", textContent: title, onclick: () => run(title) }))));
      document.addEventListener("click", (event) => {
        const title = event.target.closest(".suggestion")?.querySelector("span").textContent;
        if (requests.some((item) => item.title === title)) { event.stopImmediatePropagation(); run(title); }
      }, true);
      const needsPc = { openVoice: "Voice", voiceMic: "Voice", openCompanion: "The desktop companion", attachButton: "Reading files" };
      document.addEventListener("click", (event) => {
        const name = needsPc[event.target.closest("button")?.id]; if (!name) return;
        event.preventDefault(); event.stopImmediatePropagation(); say(`${name} only works when SimoAI is running on a PC.`);
      }, true);
      $("#openMemory").addEventListener("click", () => {
        if ($(".memory-dialog .demo-note")) return;
        $(".memory-heading").after(make("p", { className: "demo-note", textContent: "Recorded demo: these are sample notes, and changes disappear when you reload." }));
      });
    }
    if ($("#buildPrompt")) $("#buildPrompt").value = studioRequest;
    if ($("#generate")) {
      $("#prompt").value = objects[0].title;
      const open = setInterval(() => { const first = $("#history button"); if (first) { clearInterval(open); first.click(); } }, 100);
    }
  });
})();
