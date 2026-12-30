// Builds the recorded demo for GitHub Pages into demo-dist/: the real interface from public/, with
// relative addresses (Pages serves it from /SimoAI/) and demo/demo.js answering in place of the server.
import { cp, readFile, rm, writeFile } from "node:fs/promises";

const out = "demo-dist";
await rm(out, { recursive: true, force: true });
await cp("public", out, { recursive: true });
await cp("demo", `${out}/demo`, { recursive: true });

// Every replacement must match, so a change in public/ cannot silently break the demo.
async function edit(name, pairs) {
  let text = await readFile(`${out}/${name}`, "utf8");
  for (const [from, to] of pairs) {
    if (!text.includes(from)) throw new Error(`${name}: "${from}" was not found`);
    text = text.replaceAll(from, to);
  }
  await writeFile(`${out}/${name}`, text);
}
const head = ["</head>", '<link rel="stylesheet" href="demo/demo.css"><script src="demo/results.js"></script><script src="demo/demo.js"></script></head>'];
const home = ['href="/"', 'href="./"'];

await edit("index.html", [head, home, ['="/', '="']]);
await edit("studio.html", [head, home, ['="/', '="'], ["Saved on your PC", "Kept in this tab"]]);
await edit("3d.html", [head, home, ['="/', '="'], ["/vendor/three/build/three.module.js", "./demo/three/build/three.module.min.js"], ["/vendor/three/examples/jsm/", "./demo/three/examples/jsm/"]]);
await edit("styles.css", [['url("/fonts/', 'url("fonts/']]);
await edit("studio.css", [["url('/fonts/", "url('fonts/"]]);
await edit("voice.js", [['fetch("/voice-catalog.json")', 'fetch("voice-catalog.json")']]);
await edit("studio.js", [["`/studio.html?", "`studio.html?"], ["a.href=`/api/studio/projects/${project.id}/export`", "a.href=window.simoDemo.exportUrl(project)"]]);
await edit("3d.js", [["● Model files ready", "● Recorded demo: saved results only"]]);
await edit("app.js", [
  ['"/vendor/pdfjs/', '"vendor/pdfjs/'], ["`/studio.html?", "`studio.html?"],
  ["Installed locally", "Recorded demo"], ["Message SimoAI...", "Pick a recorded request"],
  ['function setStatus(type, label, help) {', 'function setStatus(type, label, help) { if (label === "Ready") { label = "Recorded demo"; help = "Saved answers. No AI is running."; }']
]);
const app = await readFile(`${out}/app.js`, "utf8");
const examples = /: \[\["Write a JavaScript function that parses.*?\]\];/;
if (!examples.test(app)) throw new Error("app.js: the starting examples were not found");
await writeFile(`${out}/app.js`, app.replace(examples, ": [...window.simoDemo.examples];"));
await writeFile(`${out}/.nojekyll`, "");
console.log(`Built ${out}/`);
