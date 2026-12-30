"""Open an approved Windows app or Chrome URL for SimoAI."""
import argparse
import json
import os
from pathlib import Path
import subprocess
import sys
from urllib.parse import urlsplit


def installed(paths, name):
    for path in paths:
        if path.is_file():
            return str(path)
    raise FileNotFoundError(f"{name} was not found.")


PROFILE = Path.home()
LOCAL = PROFILE / "AppData" / "Local"
ROAMING = PROFILE / "AppData" / "Roaming"
PROGRAMS = Path(os.environ.get("ProgramFiles", r"C:\Program Files"))
PROGRAMS_X86 = Path(os.environ.get("ProgramFiles(x86)", r"C:\Program Files (x86)"))
PROGRAM_DATA = Path(os.environ.get("ProgramData", r"C:\ProgramData"))
WINDOWS = Path(os.environ.get("SystemRoot", r"C:\Windows"))
START_MENU = Path("Microsoft/Windows/Start Menu/Programs")
SETTINGS = {
    "settings": "ms-settings:",
    "sound": "ms-settings:sound",
    "bluetooth": "ms-settings:bluetooth",
    "wifi": "ms-settings:network-wifi",
}
PACKAGED_APPS = {
    "chatgpt": "OpenAI.Codex_2p2nqsd0c76g0!App",
    "claude": "Claude_pzs8sxrjxfjjc!Claude",
}


def chrome(url=None):
    subpath = "Google/Chrome/Application/chrome.exe"
    executable = installed((root / subpath for root in (PROGRAMS, PROGRAMS_X86, LOCAL)), "Chrome")
    return [executable, url] if url else [executable]


def resolve_target(app, website):
    if website:
        address = urlsplit(website)
        if address.scheme not in ("http", "https") or not address.hostname or address.username or address.password:
            raise ValueError("Expected an HTTP or HTTPS website.")
        return "process", chrome(website)
    if app == "chrome":
        return "process", chrome()
    if app in SETTINGS:
        return "shell", [SETTINGS[app]]
    if app in PACKAGED_APPS:
        return "shell", ["shell:AppsFolder\\" + PACKAGED_APPS[app]]
    if app == "downloads":
        return "shell", ["shell:Downloads"]
    if app == "explorer":
        return "process", [installed([WINDOWS / "explorer.exe"], "File Explorer")]
    if app in ("calculator", "taskmanager"):
        name = "calc.exe" if app == "calculator" else "Taskmgr.exe"
        return "process", [installed([WINDOWS / "System32" / name], app)]
    if app == "valorant":
        link = START_MENU / "Riot Games" / "VALORANT.lnk"
        return "shell", [installed([PROGRAM_DATA / link, ROAMING / link], "VALORANT shortcut")]
    if app == "discord":
        shortcut = ROAMING / START_MENU / "Discord Inc" / "Discord.lnk"
        if shortcut.is_file():
            return "shell", [str(shortcut)]
        return "process", chrome("https://discord.com/app")
    if app == "spotify":
        executable = ROAMING / "Spotify" / "Spotify.exe"
        if executable.is_file():
            return "process", [str(executable)]
        return "process", chrome("https://open.spotify.com/")
    if app == "steam":
        paths = [root / "Steam/steam.exe" for root in (PROGRAMS_X86, PROGRAMS)]
        return "process", [installed(paths, "Steam")]
    raise ValueError("Unknown app.")


def main():
    parser = argparse.ArgumentParser()
    target = parser.add_mutually_exclusive_group(required=True)
    target.add_argument("--app")
    target.add_argument("--website")
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    try:
        method, command = resolve_target(args.app, args.website)
        if args.check:
            print(json.dumps({"method": method, "command": command}))
        elif method == "shell":
            os.startfile(command[0])
        else:
            subprocess.Popen(command, cwd=str(Path(command[0]).parent),
                             stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    except (ValueError, OSError) as error:
        print(error, file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
