import { marked } from "./vendor/marked.js";
import DOMPurify from "./vendor/purify.mjs";
import katex from "./vendor/katex/katex.mjs";

const escape = (value) => value.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
marked.use({ extensions: [
  {
    name: "mathBlock", level: "block",
    start: (source) => source.search(/\$\$|\\\[/),
    tokenizer(source) {
      const match = /^(?:\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\])(?:\n|$)/.exec(source);
      if (match) return { type: "mathBlock", raw: match[0], formula: match[1] ?? match[2] };
    },
    renderer: (token) => `<div data-math="block" data-formula="${escape(token.formula)}"></div>`
  },
  {
    name: "mathInline", level: "inline",
    start: (source) => source.search(/\$|\\\(/),
    tokenizer(source) {
      const match = /^(?:\$\$([^\n]+?)\$\$|\$([^$\n]+?)\$(?!\d)|\\\(([^\n]+?)\\\))/.exec(source);
      if (match) return { type: "mathInline", raw: match[0], formula: match[1] ?? match[2] ?? match[3], display: Boolean(match[1]) };
    },
    renderer: (token) => `<span data-math="${token.display ? "block" : "inline"}" data-formula="${escape(token.formula)}"></span>`
  }
] });

export function renderMarkdown(element, content) {
  element.innerHTML = DOMPurify.sanitize(marked.parse(content, { breaks: true }), {
    USE_PROFILES: { html: true }, FORBID_TAGS: ["img", "video", "audio", "style", "form", "input", "button"]
  });
  for (const formula of element.querySelectorAll("[data-math][data-formula]")) {
    katex.render(formula.dataset.formula, formula, { displayMode: formula.dataset.math === "block", throwOnError: false, trust: false, strict: "ignore", maxExpand: 1000, maxSize: 10 });
  }
}
