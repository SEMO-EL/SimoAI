import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { setTimeout as delay } from "node:timers/promises";

const execute = promisify(execFile);
export const SEARCH_URL = process.env.SEARXNG_BASE_URL || "http://127.0.0.1:8888";
export const SEARCH_IMAGE = "searxng/searxng:2026.11.23-a7163d091";
const container = "simoai-searxng";
let starting;
let startedDocker = false;
let lastError = "";

async function docker(args, timeout = 30000) {
  return (await execute("docker", args, { windowsHide: true, timeout, maxBuffer: 256000 })).stdout.trim();
}

export async function searchStatus() {
  try {
    const response = await fetch(SEARCH_URL + "/healthz", { signal: AbortSignal.timeout(1200) });
    return { ready: response.ok, starting: Boolean(starting), url: SEARCH_URL, error: response.ok ? "" : lastError };
  } catch { return { ready: false, starting: Boolean(starting), url: SEARCH_URL, error: lastError }; }
}

export async function ensureSearch(signal, report = () => {}) {
  signal?.throwIfAborted();
  if ((await searchStatus()).ready) return;
  if (process.env.SEARXNG_BASE_URL) throw new Error("The configured search service is offline.");
  if (!starting) starting = (async () => {
    try {
      try { await docker(["info", "--format", "{{.ID}}"], 5000); }
      catch {
        report("Starting local search");
        startedDocker = true;
        await docker(["desktop", "start"], 90000);
      }
      const details = JSON.parse(await docker(["inspect", container]));
      if (details[0]?.Config?.Labels?.["com.simoai.service"] !== "search") throw new Error("The search container name belongs to another application.");
      await docker(["start", container]);
      for (let attempt = 0; attempt < 45; attempt++) {
        if ((await searchStatus()).ready) { lastError = ""; return; }
        await delay(500);
      }
      throw new Error("SearXNG did not become ready. See the search container logs.");
    } catch (error) {
      lastError = error.message;
      throw new Error("Local search could not start. " + error.message);
    }
  })().finally(() => { starting = undefined; });
  await starting;
  signal?.throwIfAborted();
}

export async function stopSearch() {
  if (process.env.SEARXNG_BASE_URL) return;
  await starting?.catch(() => {});
  try {
    const details = JSON.parse(await docker(["inspect", container], 5000));
    if (details[0]?.Config?.Labels?.["com.simoai.service"] === "search") await docker(["stop", "--time", "3", container], 15000);
    if (startedDocker && !(await docker(["ps", "--quiet"], 5000))) await docker(["desktop", "stop"], 45000);
  } catch {}
  startedDocker = false;
}
