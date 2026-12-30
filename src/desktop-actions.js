import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { isIP } from "node:net";
import { promisify } from "node:util";

const execute = promisify(execFile);
const launcher = fileURLToPath(new URL("../scripts/open-desktop.py", import.meta.url));
const python = fileURLToPath(new URL("../runtime/voice/Scripts/python.exe", import.meta.url));

const apps = {
  chrome: ["Chrome", "Chrome", ["chrome", "google chrome", "browser", "navigateur"]],
  valorant: ["VALORANT in Riot Client", "VALORANT dans Riot Client", ["valorant", "val orant"]],
  discord: ["Discord", "Discord", ["discord"]],
  spotify: ["Spotify", "Spotify", ["spotify"]],
  chatgpt: ["ChatGPT", "ChatGPT", ["chatgpt", "chat gpt", "chat g p t", "gpt", "chatgpt app", "chat gpt app"]],
  claude: ["Claude", "Claude", ["claude", "claude ai", "claude app", "claude desktop"]],
  settings: ["Windows Settings", "les paramètres Windows", ["settings", "windows settings", "paramètres", "paramètres windows"]],
  explorer: ["File Explorer", "l’explorateur de fichiers", ["file explorer", "windows explorer", "explorer", "explorateur", "explorateur de fichiers"]],
  downloads: ["Downloads", "le dossier Téléchargements", ["downloads", "downloads folder", "téléchargements", "dossier téléchargements"]],
  calculator: ["Calculator", "la calculatrice", ["calculator", "calculatrice"]],
  taskmanager: ["Task Manager", "le gestionnaire des tâches", ["task manager", "gestionnaire des tâches"]],
  sound: ["Sound Settings", "les paramètres de son", ["sound settings", "audio settings", "microphone settings", "paramètres de son", "paramètres audio"]],
  bluetooth: ["Bluetooth Settings", "les paramètres Bluetooth", ["bluetooth settings", "paramètres bluetooth"]],
  wifi: ["Wi-Fi Settings", "les paramètres Wi-Fi", ["wifi settings", "wi-fi settings", "wi fi settings", "paramètres wifi", "paramètres wi-fi"]],
  steam: ["Steam", "Steam", ["steam"]]
};
const appNames = new Map(Object.entries(apps).flatMap(([id, app]) => app[2].map((alias) => [alias, id])));

const sites = [
  ["YouTube", "https://www.youtube.com/", ["youtube", "you tube"]],
  ["Discord", "https://discord.com/app", ["discord"]],
  ["Spotify", "https://open.spotify.com/", ["spotify"]],
  ["Google", "https://www.google.com/", ["google"]],
  ["Gmail", "https://mail.google.com/", ["gmail", "g mail"]],
  ["Google Maps", "https://maps.google.com/", ["google maps"]],
  ["GitHub", "https://github.com/", ["github", "git hub"]],
  ["Twitch", "https://www.twitch.tv/", ["twitch"]],
  ["Reddit", "https://www.reddit.com/", ["reddit"]]
];
const siteNames = new Map(sites.flatMap(([label, url, aliases]) => aliases.map((alias) => [alias, { kind: "website", label, url }])));

function website(target) {
  const known = siteNames.get(target.toLowerCase());
  if (known) return known;
  const address = target.replace(/\s+(?:dot|point)\s+/gi, ".").replace(/\s+(?:slash)\s+/gi, "/");
  if (address.length > 2048 || /[\s\\<>"'\x00-\x1f]/.test(address)) return;
  let url;
  try { url = new URL(/^[a-z][a-z\d+.-]*:/i.test(address) ? address : "https://" + address); }
  catch { return; }
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.port) return;
  const host = url.hostname;
  if (isIP(host) || !/^(?:[a-z\d](?:[a-z\d-]*[a-z\d])?\.)+(?:[a-z]{2,63}|xn--[a-z\d-]+)$/i.test(host)
      || /\.(?:localhost|local|internal|invalid|test|example|onion|lan)$/i.test(host)) return;
  return { kind: "website", label: host.replace(/^www\./, ""), url: url.href };
}

export function parseDesktopAction(text) {
  const request = String(text).trim()
    .replace(/^(?:(?:hey\s+)?simo\s*ai[, ]+)?(?:(?:can|could|would) you\s+|peux-tu\s+)?(?:please\s+)?/i, "")
    .replace(/(?:,?\s+(?:please|s['’]il te plaît))?[.!?]+$/i, "")
    .replace(/,?\s+(?:please|s['’]il te plaît)$/i, "").trim();
  const command = request.match(/^(open|launch|start|go to|navigate to|visit|ouvre|lance|démarre|visite|va sur)\s+(.+)$/i);
  if (!command) return;
  const verb = command[1].toLowerCase();
  const target = command[2].replace(/^(?:(?:the )?(?:website|site web|site)\s+|(?:the|le|la|les)\s+|l['’])/i, "").trim();
  // Recognize this exact sequence as one browser navigation.
  const chromeAndSite = target.match(/^(?:google )?chrome(?:\s*,\s*|\s+)(?:(?:and(?: then)?|then|et(?: puis)?|puis)\s+)?(?:go to|navigate to|open|visit|va sur|ouvre|visite)\s+(.+)$/i);
  if (chromeAndSite) return website(chromeAndSite[1]);
  const inChrome = target.match(/^(.+)\s+(?:in|on|dans|sur)\s+(?:google )?chrome$/i);
  if (inChrome) return website(inChrome[1]);

  const explicitSite = /^(?:go to|navigate to|visit|visite|va sur)$/i.test(verb) || /^(?:the )?(?:website|site web|site)\s+/i.test(command[2]);
  const id = appNames.get(target.toLowerCase());
  if (id && !explicitSite) return { kind: "app", id };
  if (explicitSite || /^(?:open|ouvre)$/i.test(verb) || siteNames.has(target.toLowerCase())) return website(target);
}

export async function runDesktopAction(action, { signal, language, check = false } = {}) {
  const french = language === "french";
  if (process.platform !== "win32") return french ? "L’ouverture d’applications est disponible sur Windows." : "Opening apps by voice is available on Windows.";
  const args = action.kind === "app" ? ["--app", action.id] : ["--website", action.url];
  if (check) args.push("--check");
  const label = action.kind === "app" ? apps[action.id][french ? 1 : 0] : action.label;
  try {
    const { stdout } = await execute(python, [launcher, ...args], { windowsHide: true, timeout: 6000, signal });
    if (check) return JSON.parse(stdout);
    return french ? `J’ouvre ${label}.` : `Opening ${label}.`;
  } catch (error) {
    if (signal?.aborted || check) throw error;
    console.warn("SimoAI could not open", label, error.stderr?.trim() || error.code);
    return french ? `Je n’ai pas pu ouvrir ${label}.` : `I couldn’t open ${label} on this PC.`;
  }
}
