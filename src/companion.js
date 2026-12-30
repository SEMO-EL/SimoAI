import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createWriteStream, readFileSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

export function createCompanion(root, port) {
  const catalog = JSON.parse(readFileSync(join(root, "public", "voice-catalog.json"), "utf8"));
  const folder = join(root, "outputs");
  const filename = join(folder, "desktop-companion.json");
  const key = randomUUID();
  let child, opening, active, settings;
  let saved;
  let writes = Promise.resolve();

  function load() {
    return saved ??= readFile(filename, "utf8").then(JSON.parse).then((data) => ({
      profile: data.profile, motion: data.motion !== false, messages: data.messages || []
    })).catch((error) => {
      if (error.code !== "ENOENT") throw error;
      return { profile: catalog.profiles[0], motion: true, messages: [] };
    });
  }

  function save(data) {
    const snapshot = JSON.stringify(data);
    writes = writes.catch(() => {}).then(async () => {
      await mkdir(folder, { recursive: true });
      await writeFile(filename + ".tmp", snapshot);
      await rename(filename + ".tmp", filename);
    });
    void writes.catch((error) => console.error("Could not save desktop companion data:", error.message));
    return writes;
  }

  async function configure(body) {
    if (!body.profile) return;
    const profile = body.profile;
    if (typeof profile.id !== "string" || !/^[a-z0-9-]{1,60}$/.test(profile.id)
        || !catalog.models.some((item) => item.id === profile.model)
        || !catalog.voices.some((item) => item.id === profile.voice && item.language === profile.language)) {
      throw Object.assign(new Error("Choose a valid voice character."), { statusCode: 400 });
    }
    const data = await load();
    const messages = Array.isArray(body.messages) ? body.messages.filter((entry) =>
      entry && ["user", "assistant"].includes(entry.role) && typeof entry.content === "string"
    ).slice(-12).map(({ role, content, desktopId }) => ({ role, content: content.slice(0, 2000), desktopId })) : [];
    settings = { profileId: profile.id, messages };
    data.profile = {
      id: profile.id, name: String(profile.name || "SimoAI").slice(0, 40),
      personality: String(profile.personality || "").slice(0, 1000), model: profile.model,
      voice: profile.voice, language: profile.language, webMode: profile.webMode
    };
    data.motion = body.motion !== false;
    await save(data);
    if (child?.stdin.writable) child.stdin.write(data.motion ? "motion on\n" : "motion off\n");
  }

  async function open() {
    if (opening) return opening;
    if (child) { child.stdin.write("show\n"); return { shortcut: child.shortcut }; }
    if (process.platform !== "win32") throw Object.assign(new Error("The desktop companion is available on Windows."), { statusCode: 501 });
    opening = (async () => {
      const data = await load();
      await mkdir(folder, { recursive: true });
      const log = createWriteStream(join(folder, "desktop-companion.log"), { flags: "a" });
      log.on("error", (error) => console.error(error.message));
      const python = join(root, "runtime", "voice", "Scripts", "python.exe");
      const processHandle = spawn(python, ["-u", join(root, "scripts", "desktop-companion.py")], {
        cwd: root, windowsHide: true, stdio: ["pipe", "pipe", "pipe"],
        env: { ...process.env, SIMOAI_COMPANION_KEY: key, SIMOAI_COMPANION_PORT: String(port), SIMOAI_COMPANION_MOTION: data.motion ? "on" : "off" }
      });
      child = processHandle;
      processHandle.stdin.on("error", () => {});
      processHandle.stderr.pipe(log);
      processHandle.once("close", () => { if (child === processHandle) child = undefined; log.end(); });
      return new Promise((resolve, reject) => {
        const timeout = setTimeout(() => {
          processHandle.kill();
          reject(new Error("The desktop companion did not open. Check outputs/desktop-companion.log."));
        }, 8000);
        const fail = (error) => { clearTimeout(timeout); reject(error); };
        processHandle.once("error", fail);
        processHandle.once("exit", () => fail(new Error("The desktop companion closed. Check outputs/desktop-companion.log.")));
        let pending = "";
        processHandle.stdout.setEncoding("utf8").on("data", (chunk) => {
          pending += chunk;
          if (!pending.includes("\n")) return;
          const lines = pending.split("\n"); pending = lines.pop();
          for (const line of lines) {
            if (!line.startsWith("ready:")) continue;
            clearTimeout(timeout);
            processHandle.shortcut = line.slice(6).trim();
            resolve({ shortcut: processHandle.shortcut });
          }
        });
      });
    })().finally(() => { opening = undefined; });
    return opening;
  }

  async function inbox(after) {
    const data = await load();
    const index = after ? data.messages.findIndex((message) => message.desktopId === after) : -1;
    return { active: Boolean(active), messages: data.messages.slice(index + 1) };
  }

  function session() {
    const id = randomUUID();
    let data, profile, closed = false;
    return {
      async start() {
        data = await load();
        if (closed) throw new Error("Voice connection closed.");
        profile = data.profile;
        const context = settings?.profileId === profile.id ? settings.messages : [];
        const known = new Set(context.map((entry) => entry.desktopId));
        const desktop = data.messages.filter((entry) => entry.characterId === profile.id && !known.has(entry.desktopId));
        active = id;
        return { ...profile, assistantName: profile.name, messages: [...context, ...desktop].slice(-12) };
      },
      record(event, model) {
        if (!profile || !["user", "reply_done"].includes(event.type) || !event.text?.trim()) return;
        data.messages.push({
          desktopId: randomUUID(), characterId: profile.id, characterName: profile.name,
          role: event.type === "user" ? "user" : "assistant", content: event.text,
          voice: true, model, sources: event.sources, interrupted: event.interrupted, createdAt: Date.now()
        });
        if (data.messages.length > 400) data.messages.splice(0, data.messages.length - 400);
        void save(data);
      },
      close() { closed = true; if (active === id) active = undefined; }
    };
  }

  async function stop() {
    child?.stdin.end();
    await writes.catch(() => {});
  }

  return { open, configure, inbox, session, stop, authorize: (request) =>
    !request.headers.origin && request.headers["x-simoai-companion"] === key, get running() { return Boolean(child); } };
}
