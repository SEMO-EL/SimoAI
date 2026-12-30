"""A small Windows companion for SimoAI's existing local voice service."""
import asyncio
import ctypes
from ctypes import wintypes
import json
import math
import os
from pathlib import Path
from queue import Empty, Queue
import subprocess
import sys
from threading import Thread
import tkinter as tk

import aiohttp
import sounddevice as sd

# Load NumPy's native audio dependencies on the main thread before Tk and hotkeys.
# Importing them for the first time inside the voice thread can block on Windows.
from companion_audio import VoiceSession


USER32 = ctypes.windll.user32
USER32.GetParent.argtypes = (wintypes.HWND,)
USER32.GetParent.restype = wintypes.HWND
USER32.SetWindowPos.argtypes = (wintypes.HWND, wintypes.HWND, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int, wintypes.UINT)
PORT = int(os.environ["SIMOAI_COMPANION_PORT"])
KEY = os.environ["SIMOAI_COMPANION_KEY"]
ADDRESS = f"http://127.0.0.1:{PORT}"
VOICE_URL = ADDRESS + "/api/companion/voice"
POSITION = Path("outputs/desktop-companion-position.json")
WIDTH, HEIGHT = 108, 82
TRANSPARENT = "#010204"
HOTKEYS = [(0x0002, "Ctrl+Space"), (0x0006, "Ctrl+Shift+Space")]


def hotkey_loop(events):
    # Register the chord with Windows. No keyboard hook or key logging.
    for modifiers, label in HOTKEYS:
        if USER32.RegisterHotKey(None, 1, modifiers | 0x4000, 0x20):
            break
    else:
        events.put(("shortcut", ""))
        return
    events.put(("shortcut", label))
    try:
        message = wintypes.MSG()
        while USER32.GetMessageW(ctypes.byref(message), None, 0, 0) > 0:
            if message.message == 0x0312:
                events.put(("toggle", None))
    finally:
        USER32.UnregisterHotKey(None, 1)


async def receive_event(socket):
    packet = await socket.receive()
    if packet.type == aiohttp.WSMsgType.TEXT:
        event = packet.json()
        if event.get("type") == "error":
            raise RuntimeError(event.get("message") or "Voice service error")
        return event
    if packet.type == aiohttp.WSMsgType.BINARY:
        return packet.data
    raise RuntimeError("Voice connection closed")


async def voice_session(events):
    timeout = aiohttp.ClientTimeout(total=None, connect=5, sock_connect=5)
    async with aiohttp.ClientSession(timeout=timeout, trust_env=False) as client:
        async with client.ws_connect(VOICE_URL, headers={"X-SimoAI-Companion": KEY},
                                     heartbeat=8, timeout=aiohttp.ClientWSTimeout(ws_close=1)) as socket:
            await socket.send_json({"type": "start"})
            async with asyncio.timeout(65):
                while True:
                    event = await receive_event(socket)
                    if isinstance(event, dict) and event.get("type") == "ready":
                        break
                    if isinstance(event, dict) and event.get("type") == "state":
                        message = event.get("message", "")
                        label = "Loading voices" if "Kokoro" in message else "Loading speech" if "recognition" in message else "Loading models"
                        events.put(("state", label))
            events.put(("state", "Starting mic"))
            await VoiceSession(socket, events, receive_event).run()


class Companion:
    def __init__(self):
        self.events = Queue()
        self.loop = None
        self.task = None
        self.call = None
        self.state = "Ready"
        self.error = ""
        self.shortcut = ""
        self.motion = os.environ.get("SIMOAI_COMPANION_MOTION") != "off"
        self.phase = 0
        self.level = 0
        self.drag = None
        self.closed = False
        self.root = tk.Tk(className="SimoAICompanion")
        self.root.withdraw()
        self.root.title("SimoAI Companion")
        self.root.overrideredirect(True)
        self.root.attributes("-toolwindow", True, "-topmost", True, "-transparentcolor", TRANSPARENT)
        self.canvas = tk.Canvas(self.root, width=WIDTH, height=HEIGHT, background=TRANSPARENT, highlightthickness=0, cursor="hand2")
        self.canvas.pack()
        self.root.update_idletasks()
        self.canvas.bind("<ButtonPress-1>", self.grab)
        self.canvas.bind("<B1-Motion>", self.move)
        self.canvas.bind("<ButtonRelease-1>", self.release)
        self.canvas.bind("<Button-3>", self.show_menu)
        self.root.protocol("WM_DELETE_WINDOW", self.close)
        self.root.after(55, self.poll)
        self.root.after(70, self.animate)
        self.root.deiconify()
        self.place()
        self.draw()
        Thread(target=hotkey_loop, args=(self.events,), daemon=True).start()
        Thread(target=self.parent_input, daemon=True).start()

    def place(self):
        area = wintypes.RECT()
        USER32.SystemParametersInfoW(48, 0, ctypes.byref(area), 0)
        x, y = area.right - WIDTH - 20, area.bottom - HEIGHT - 16
        try:
            saved_x, saved_y = json.loads(POSITION.read_text())
            if self.position_valid(saved_x, saved_y):
                x, y = saved_x, saved_y
        except (OSError, ValueError, TypeError):
            pass
        self.set_position(x, y)

    @staticmethod
    def position_valid(x, y):
        # Use the virtual desktop so the widget can be moved to another display.
        left, top, width, height = (USER32.GetSystemMetrics(metric) for metric in (76, 77, 78, 79))
        return left <= x <= left + width - WIDTH and top <= y <= top + height - HEIGHT

    def set_position(self, x, y):
        self.root.geometry(f"{WIDTH}x{HEIGHT}")
        self.root.update_idletasks()
        # SetWindowPos uses virtual desktop coordinates, including negative ones.
        hwnd = USER32.GetParent(self.root.winfo_id()) or self.root.winfo_id()
        USER32.SetWindowPos(hwnd, -1, x, y, WIDTH, HEIGHT, 0x0010)
        self.position = (x, y)

    def rounded(self, left, top, right, bottom, radius, **style):
        self.canvas.create_polygon(
            left + radius, top, right - radius, top, right, top, right, top + radius,
            right, bottom - radius, right, bottom, right - radius, bottom, left + radius, bottom,
            left, bottom, left, bottom - radius, left, top + radius, left, top,
            smooth=True, **style
        )

    def draw(self):
        c = self.canvas
        c.delete("all")
        color = {"Listening": "#77dfd0", "Speaking": "#9cc7ff"}.get(self.state, "#a7d7df")
        if self.error:
            color = "#f3a591"
        c.create_line(54, 16, 50, 6, fill="#668a9a", width=2)
        c.create_oval(47, 2, 53, 8, fill=color, outline="#244858")
        self.rounded(33, 53, 75, 67, 7, fill="#152b39", outline="#4c7183")
        self.rounded(12, 27, 23, 47, 4, fill="#1a3541", outline="#4c7183")
        self.rounded(85, 27, 96, 47, 4, fill="#1a3541", outline="#4c7183")
        self.rounded(17, 11, 91, 60, 12, fill="#18303f", outline="#6b98a9", width=2)
        self.rounded(23, 17, 85, 54, 8, fill="#081820", outline="#3a6473")
        c.create_line(30, 22, 78, 22, fill="#152c37")
        if self.state in ("Listening", "Speaking"):
            for i in range(9):
                envelope = 1 - abs(i - 4) / 5
                fluctuation = 0.35 + 0.65 * abs(math.sin(i * 1.13 + self.phase * 0.22))
                height = 1.6 + self.level * 11 * envelope * fluctuation
                x = 34 + i * 5
                c.create_line(x, 35 - height, x, 35 + height, fill=color, width=2, capstyle=tk.ROUND)
        elif self.call:
            for i in range(3):
                x = 44 + i * 10
                r = 3 if self.phase % 3 == i else 2
                c.create_oval(x-r, 35-r, x+r, 35+r, fill=color, outline="")
        else:
            for x in (42, 66):
                self.rounded(x-3, 28, x+3, 39, 2, fill=color, outline="")
            c.create_arc(49, 36, 59, 43, start=200, extent=140, style=tk.ARC, outline=color, width=1)
        label = self.state if self.call or self.error else self.shortcut or "SimoAI"
        self.rounded(6, 62, 102, 81, 8, fill="#0a1821", outline="#385566")
        c.create_text(54, 71, text=label, fill=color, font=("Segoe UI", 8, "bold"))

    def animate(self):
        if self.call and self.motion:
            self.phase = (self.phase + 1) % 300
            self.level *= 0.85
            self.draw()
        self.root.after(70, self.animate)

    def grab(self, event):
        self.drag = (event.x_root, event.y_root, *self.position, False)

    def move(self, event):
        if not self.drag:
            return
        down_x, down_y, start_x, start_y, moved = self.drag
        dx, dy = event.x_root - down_x, event.y_root - down_y
        if abs(dx) + abs(dy) < 6 and not moved:
            return
        self.drag = (down_x, down_y, start_x, start_y, True)
        if self.position_valid(start_x + dx, start_y + dy):
            self.set_position(start_x + dx, start_y + dy)

    def release(self, event):
        moved = self.drag and self.drag[-1]
        self.drag = None
        if moved:
            try:
                POSITION.write_text(json.dumps(self.position))
            except OSError:
                pass
        else:
            self.open_page()

    @staticmethod
    def open_page():
        folders = [os.environ.get(name, "") for name in ("ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA")]
        for folder in folders:
            if folder:
                chrome = Path(folder) / "Google/Chrome/Application/chrome.exe"
                if chrome.is_file():
                    subprocess.Popen([str(chrome), ADDRESS + "/"], close_fds=True)
                    return
        os.startfile(ADDRESS + "/")

    def show_menu(self, event):
        menu = tk.Menu(self.root, tearoff=False)
        menu.add_command(label="Open SimoAI", command=self.open_page)
        menu.add_command(label="Stop voice" if self.call else "Talk", accelerator=self.shortcut, command=self.toggle)
        if self.error:
            menu.add_command(label=self.error[:80], state="disabled")
        menu.add_separator()
        menu.add_command(label="Close companion", command=self.close)
        menu.tk_popup(event.x_root, event.y_root)
        menu.grab_release()

    def toggle(self):
        if self.closed:
            return
        if self.call:
            self.call["cancelled"] = True
            loop, task = self.loop, self.task
            if loop and task and not loop.is_closed():
                loop.call_soon_threadsafe(task.cancel)
            self.state = "Stopping"
        else:
            self.call = {"cancelled": False}
            self.error = ""
            self.state = "Starting"
            Thread(target=self.run_voice, args=(self.call,), daemon=True).start()
        self.draw()

    def run_voice(self, call):
        async def run():
            self.loop = asyncio.get_running_loop()
            self.task = asyncio.current_task()
            if not call["cancelled"]:
                await voice_session(self.events)

        error = ""
        try:
            asyncio.run(run())
        except asyncio.CancelledError:
            pass
        except Exception as exc:
            if isinstance(exc, sd.PortAudioError):
                error = "Check your Windows microphone and speakers."
            else:
                error = str(exc) or "Voice timed out. Try again."
            print(error, file=sys.stderr, flush=True)
        finally:
            self.loop = self.task = None
            self.events.put(("finished", error))

    def parent_input(self):
        for line in sys.stdin:
            self.events.put(("parent", line.strip()))
        self.events.put(("parent", "quit"))

    def poll(self):
        while True:
            try:
                kind, value = self.events.get_nowait()
            except Empty:
                break
            if kind == "parent" and value == "quit":
                self.close()
                if not self.call:
                    return
            elif kind == "parent" and value == "show":
                self.root.deiconify()
                self.root.attributes("-topmost", True)
            elif kind == "parent" and value.startswith("motion "):
                self.motion = value == "motion on"
            elif kind == "toggle":
                self.toggle()
            elif kind == "shortcut":
                self.shortcut = value
                print("ready:" + value, flush=True)
            elif kind == "state" and self.call and not self.call["cancelled"]:
                self.state = value
                self.level = 0
            elif kind == "level" and self.call and not self.call["cancelled"] and self.motion:
                source, level = value
                if source == self.state:
                    self.level = max(level, self.level * 0.82)
            elif kind == "finished":
                self.call = None
                self.error = value
                self.level = 0
                self.state = "Voice error" if value else "Ready"
            if self.closed and not self.call:
                self.root.destroy()
                return
            self.draw()
        self.root.after(55, self.poll)

    def close(self):
        if self.closed:
            return
        if self.call:
            self.toggle()
        self.closed = True
        self.root.withdraw()
        if not self.call:
            self.root.destroy()


if __name__ == "__main__":
    Companion().root.mainloop()
