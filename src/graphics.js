import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { ollamaChat, ROUTER_MODEL } from "./ollama.js";

const colorSchema = { type: "string", pattern: "^(#[0-9a-fA-F]{6}|transparent)$" };
const bounds = { x: [0, 1000], y: [0, 625], width: [0, 1000], height: [0, 625], strokeWidth: [0, 16], fontSize: [0, 96], startScale: [0, 2], endScale: [0, 2], startOpacity: [0, 1], endOpacity: [0, 1], moveX: [-1000, 1000], moveY: [-625, 625] };
const properties = {
  shape: { type: "string", enum: ["circle", "rectangle", "line", "text"] },
  x: { type: "number" }, y: { type: "number" }, width: { type: "number" }, height: { type: "number" },
  fill: colorSchema, stroke: colorSchema, strokeWidth: { type: "number" },
  text: { type: "string", maxLength: 150 }, fontSize: { type: "number" },
  startScale: { type: "number" }, endScale: { type: "number" },
  startOpacity: { type: "number" }, endOpacity: { type: "number" },
  moveX: { type: "number" }, moveY: { type: "number" }
};
for (const [key, [minimum, maximum]] of Object.entries(bounds)) Object.assign(properties[key], { minimum, maximum });
const SCENE_SCHEMA = { type: "object", properties: { background: colorSchema, elements: { type: "array", minItems: 1, maxItems: 20, items: { type: "object", properties, required: Object.keys(properties), additionalProperties: false } } }, required: ["background", "elements"], additionalProperties: false };
const color = (value) => typeof value === "string" && /^(#[\da-f]{6}|transparent)$/i.test(value);
export function validateScene(scene) {
  if (!scene || !color(scene.background) || !Array.isArray(scene.elements) || !scene.elements.length || scene.elements.length > 20) throw new Error("The graphics model returned an invalid scene.");
  for (const element of scene.elements) {
    if (!properties.shape.enum.includes(element.shape) || !color(element.fill) || !color(element.stroke) || typeof element.text !== "string" || element.text.length > 150) throw new Error("The graphics model returned an invalid element.");
    for (const [key, [min, max]] of Object.entries(bounds)) if (!Number.isFinite(element[key]) || element[key] < min || element[key] > max) throw new Error(`Invalid graphics value: ${key}`);
  }
  return scene;
}

export async function renderGraphic(task, reference, { signal, report }, options = {}) {
  const animation = task.tool === "animation";
  report(animation ? "Planning precise motion" : "Planning the diagram");
  const answer = await ollamaChat([
    { role: "system", content: `Design a clean, accurate 2D ${animation ? "animation" : "diagram"} as JSON. Logical canvas is 1000 x 625. Choose only simple circles, rectangles, lines, and text. Use exact #RRGGBB colors or transparent. Preserve ALL requested colors, labels, formulas and background. Write the actual correct formula, never just the word 'formula'. Use Unicode math (e.g. π, ²), not LaTeX syntax. Never insert decorative artwork.
For circle/rectangle x,y is CENTER; width,height is size. Circles use width as diameter. For text x,y is TOP LEFT, width,height is available text box; fontSize is logical pixels. For lines x,y is the start and width,height is endpoint displacement (nonnegative).
Keep every shape and text box within the canvas and keep labels outside shapes unless requested inside. For a circle with formula to its side, a useful layout is circle center (290,310), diameter 350, and formula text at (540,250) in a 420x100 box. Black outline #000000, light-blue fill #ADD8E6, white #FFFFFF background means exactly those colors.
Animation interpolates from startScale/startOpacity to endScale/endOpacity with smooth easing, and moves by moveX/moveY. A DOT GROWING into a circle requires startScale=0.015 and endScale=1 on the circle, with BOTH opacities=1 so the initial dot is visible. Static items use both scales=1, both opacities=1, no movement. Labels can fade in with startOpacity=0,endOpacity=1 but keep both text scales=1. Keep camera fixed. Use the background property instead of adding a background rectangle. Output all required fields; irrelevant values can be zero (fontSize defaults 40), text="" for shapes. EndScale=1. Do not add objects outside the request.` },
    { role: "user", content: JSON.stringify({ request: task.prompt, referenceDesign: reference?.scene || null }) }
  ], ROUTER_MODEL, { signal, format: SCENE_SCHEMA, temperature: 0, numPredict: 2400 });
  let scene;
  try { scene = validateScene(JSON.parse(answer.message.content)); }
  catch (error) { throw new Error(`Could not create a valid graphics layout: ${error.message}. Your written answer is still available.`); }
  const id = randomUUID();
  const duration = [49, 73, 121].includes(Number(options.frames)) ? Number(options.frames) / 24 : 3;
  report(animation ? "Rendering the motion graphic" : "Rendering the diagram");
  const python = process.env.SIMOAI_PYTHON || (process.platform === "win32" ? join(process.env.LOCALAPPDATA, "Comfy-Desktop", "ComfyUI-Installs", "ComfyUI", "ComfyUI", ".venv", "Scripts", "python.exe") : "python3");
  await new Promise((resolve, reject) => {
    const child = spawn(python, [fileURLToPath(new URL("../scripts/render-graphic.py", import.meta.url))], { windowsHide: true, stdio: ["pipe", "ignore", "pipe"], signal });
    let errorText = "";
    child.stderr.on("data", (chunk) => { errorText = (errorText + chunk).slice(-3000); });
    const timer = setTimeout(() => { child.kill(); reject(new Error("Graphics rendering timed out.")); }, 60000);
    child.on("error", (error) => { clearTimeout(timer); reject(error); });
    child.on("close", (code) => { clearTimeout(timer); code === 0 ? resolve() : reject(new Error(`Graphics rendering failed: ${errorText || code}`)); });
    child.stdin.on("error", () => {});
    child.stdin.end(JSON.stringify({ id, scene, animation, duration }));
  });
  return { provider: "graphics", model: animation ? "Motion graphics" : "Diagram renderer", prompt: task.prompt, scene, ...(animation ? { video: `/api/media/${id}.mp4`, mode: "motion-graphic" } : { image: `/api/media/${id}.png`, imageWidth: 1024, imageHeight: 640 }) };
}
