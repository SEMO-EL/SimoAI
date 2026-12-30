import test from "node:test";
import assert from "node:assert/strict";
import { publicAddress, needsWeb, extractArticle, readPage, citeAnswer } from "../src/web.js";

test("web reading rejects local, private, mapped and reserved addresses", async () => {
  for (const ip of ["127.0.0.1", "10.0.0.1", "169.254.169.254", "172.16.1.1", "192.168.0.1", "100.64.0.1", "0.0.0.0", "::1", "::ffff:127.0.0.1", "fc00::1", "2001:db8::1"]) assert.equal(publicAddress(ip), false, ip);
  for (const ip of ["1.1.1.1", "8.8.8.8", "2606:4700:4700::1111"]) assert.equal(publicAddress(ip), true, ip);
  for (const url of ["http://127.0.0.1:3000/", "http://[::1]/", "http://192.168.0.1/", "file:///C:/Windows/win.ini", "http:///go/v1/test", "http://internal/", "https://user:password@example.com/"]) await assert.rejects(readPage(url));
  await assert.rejects(readPage("https://example.com/", AbortSignal.abort()));
});

test("web mode preserves ordinary conversation and explicit off", () => {
  assert.equal(needsWeb("Hello, how are you?", "auto"), false);
  assert.equal(needsWeb("Explain the area of a circle", "auto"), false);
  for (const prompt of ["Search the web for Python releases", "What is the latest stable Python release?", "Read https://example.com", "Quelle est la météo aujourd’hui ?"]) assert.equal(needsWeb(prompt, "auto"), true);
  assert.equal(needsWeb("Search today's news", "off"), false);
  assert.equal(needsWeb("Hello", "always"), true);
});

test("reader extracts article text without scripts, forms or navigation", () => {
  const article = extractArticle('<title>A useful page</title><nav>Navigation noise</nav><article><h1>Local search</h1><p>A public article explains a useful topic clearly.</p></article><script>throw new Error("never run")</script><form>secret fields</form>', "https://example.com/");
  assert.equal(article.title, "A useful page");
  assert.match(article.text, /public article/);
  assert.doesNotMatch(article.text, /Navigation noise|never run|secret fields/);
});

test("citations use supplied source links and expose snippet limitations", () => {
  const sources = [{ id: 1, url: "https://example.com/", title: "Example", read: false }];
  const result = citeAnswer({ message: { role: "assistant", content: "Evidence [1], unknown [8], existing [1](https://example.com/)." } }, { sources, warning: "Only snippets were accessible." });
  assert.equal(result.message.content, "Evidence [1](https://example.com/), unknown , existing [1](https://example.com/).");
  assert.deepEqual(result.sources, sources);
  assert.match(result.warning, /snippets/);
});
