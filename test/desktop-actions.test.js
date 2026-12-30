import test from "node:test";
import assert from "node:assert/strict";
import { parseDesktopAction } from "../src/desktop-actions.js";

test("opens the requested app or website and treats a Chrome navigation as one action", () => {
  for (const [text, id] of [
    ["Open Google Chrome.", "chrome"], ["Launch VALORANT.", "valorant"], ["Open Discord.", "discord"],
    ["Start Spotify.", "spotify"], ["Can you open Windows Settings, please?", "settings"],
    ["Open File Explorer.", "explorer"], ["Ouvre les paramètres Bluetooth.", "bluetooth"],
    ["Open the downloads folder.", "downloads"], ["Open Task Manager.", "taskmanager"],
    ["Open sound settings.", "sound"], ["Open Wi Fi settings.", "wifi"], ["Open calculator.", "calculator"],
    ["Launch Steam.", "steam"], ["Open Chat GPT.", "chatgpt"], ["Open Claude.", "claude"]
  ]) assert.deepEqual(parseDesktopAction(text), { kind: "app", id }, text);
  for (const [text, url] of [
    ["Open Chrome and then go to YouTube.", "https://www.youtube.com/"],
    ["Ouvre Chrome puis va sur YouTube.", "https://www.youtube.com/"],
    ["Open Spotify in Chrome.", "https://open.spotify.com/"],
    ["Open example dot com.", "https://example.com/"],
    ["Go to https://example.org/KeepCase?q=1", "https://example.org/KeepCase?q=1"]
  ]) {
    assert.equal(parseDesktopAction(text)?.kind, "website", text);
    assert.equal(parseDesktopAction(text)?.url, url, text);
  }
});

test("recognizes explicit requests without acting on quoted text, app arguments or other protocols", () => {
  for (const text of [
    "How do I open Discord?", "Don't open Spotify.", '"Open VALORANT"', "Open Discord and send a message",
    "Open the terminal.", "Open Chrome --remote-debugging-port=9222", "Open https://user@example.com/",
    "Go to javascript:alert(1)", "Open file:///C:/Windows/notepad.exe", "Open ms-settings:privacy",
    "Open http://127.0.0.1/admin", "Open http://[::1]/", "Open http://example.local", "Open two words.com"
  ]) assert.equal(parseDesktopAction(text), undefined, text);
});
