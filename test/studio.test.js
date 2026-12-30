import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StudioStore, projectFiles, filePath, inspectFiles, previewDocument, projectZip, buildProject, appendContinuation } from "../src/studio.js";
const html = '<!doctype html><html><head><title>Example</title></head><body><h1>Hello</h1></body></html>';
test("Studio validates paths, file counts and syntax without executing generated scripts", () => {
  for(const path of ["../secret.js","/app.js","C:/file.js","a/../b.js",".env","src\\app.js","x//y.js"]) assert.throws(()=>filePath(path));
  assert.equal(filePath("src/app.js"),"src/app.js");
  assert.throws(()=>projectFiles({"x.js":""}));
  assert.throws(()=>projectFiles(Object.fromEntries(Array.from({length:13},(_,i)=>[`f${i}.js`,""]))));
  delete globalThis.studioUnsafe;
  assert.deepEqual(inspectFiles({"index.html":html,"app.js":"globalThis.studioUnsafe=true;"},"index.html"),[]);
  assert.equal(globalThis.studioUnsafe,undefined);
  assert.ok(inspectFiles({"index.html":html,"app.js":"const x ="},"index.html")[0].includes("app.js"));
});
test("Studio previews inline local assets with a restrictive policy and error bridge", () => {
  const source=html.replace("</head>",'<base href="http://evil.test"><meta http-equiv="refresh" content="0;url=http://evil.test"><link rel="stylesheet" href="style.css"></head>').replace("</body>",'<script src="app.js"></script><iframe src="http://evil.test"></iframe></body>');
  const preview=previewDocument({"index.html":source,"style.css":"body{color:red}","app.js":"console.log('ok')"},"index.html","test-token");
  assert.ok(preview.includes("connect-src 'none'"));assert.ok(preview.includes("test-token"));assert.ok(preview.includes("console.log('ok')"));
  assert.ok(!preview.includes('<script src='));assert.ok(!preview.includes('<iframe'));assert.ok(!preview.includes('http-equiv="refresh"'));assert.ok(!preview.includes('<base'));
});
test("Studio persists versions, rejects concurrent overwrites and exports correct ZIP CRC", async () => {
  const dir=await mkdtemp(join(tmpdir(),"simo-studio-"));
  try {
    const store=new StudioStore(dir), project=await store.save({files:{"index.html":html},entry:"index.html",title:"A"});
    const updated=await store.save({id:project.id,expectedRevision:1,files:{"index.html":html.replace("Hello","Updated")},entry:"index.html"});
    assert.equal(updated.versions.length,2);assert.equal((await new StudioStore(dir).get(project.id)).revision,2);
    await assert.rejects(store.save({id:project.id,expectedRevision:1,files:{"index.html":html}}),/changed/);
    const zip=projectZip({"test.txt":"123456789"});assert.equal(zip.readUInt32LE(0),0x04034b50);assert.equal(zip.readUInt32LE(14),0xcbf43926);
  }finally{await rm(dir,{recursive:true,force:true});}
});
test("Studio continues cutoffs, repairs syntax and commits only complete uncancelled builds", async () => {
  const dir=await mkdtemp(join(tmpdir(),"simo-studio-build-"));
  try {
    const store=new StudioStore(dir), project=await store.save({files:{"index.html":html}}), stages=[];
    const responses=[{title:"Built",entry:"index.html",files:[{path:"index.html",description:"A working page"}]}, '<!doctype html><html><head></head><body><h1>Built', '</h1></body></html>'];
    let calls=0;
    const result=await buildProject({projectId:project.id,expectedRevision:1,instruction:"Build a page"},{signal:new AbortController().signal,report:s=>stages.push(s)},{store,chat:async()=>{const value=responses[calls++];return {message:{content:typeof value==="object"?JSON.stringify(value):value},doneReason:calls===2?"length":"stop"};}});
    assert.equal(calls,3);assert.ok(stages.some(s=>s.startsWith("Continuing")));assert.equal(result.project.revision,2);assert.deepEqual(result.diagnostics,[]);
    assert.equal(appendContinuation("a".repeat(40)+"overlap".repeat(5),"overlap".repeat(5)+"rest"),"a".repeat(40)+"overlap".repeat(5)+"rest");
    const controller=new AbortController();controller.abort();
    await assert.rejects(buildProject({projectId:project.id,expectedRevision:2,instruction:"Change"},{signal:controller.signal,report:()=>{}},{store,chat:()=>assert.fail("No call after cancellation")}));
    assert.equal((await store.get(project.id)).revision,2);
  }finally{await rm(dir,{recursive:true,force:true});}
});

test("Studio bounds continuation and repairs invalid JavaScript once", async () => {
  const dir=await mkdtemp(join(tmpdir(),"simo-studio-limits-"));
  try {
    const store=new StudioStore(dir), project=await store.save({files:{"index.html":html}});
    let count=0;
    const results=[JSON.stringify({title:"Bounded",entry:"index.html",files:[{path:"index.html",description:"Page"}]}),html,"\n<!-- continuation one -->","\n<!-- continuation two -->"];
    const built=await buildProject({projectId:project.id,expectedRevision:1,instruction:"Build"},{signal:new AbortController().signal,report:()=>{}},{store,chat:async()=>({message:{content:results[count++]},doneReason:count===1?"stop":"length"})});
    assert.equal(count,4);assert.equal(built.warnings.length,1);
    const repairs=[JSON.stringify({title:"Fixed",entry:"index.html",files:[{path:"app.js",description:"Script"}]}),"const = ;","const answer = 42;"];
    count=0;
    const fixed=await buildProject({projectId:project.id,expectedRevision:2,instruction:"Add script"},{signal:new AbortController().signal,report:()=>{}},{store,chat:async()=>({message:{content:repairs[count++]},doneReason:"stop"})});
    assert.equal(count,3);assert.equal(fixed.project.versions.at(-1).files["app.js"],"const answer = 42;");
    assert.deepEqual(fixed.diagnostics,[]);
  }finally{await rm(dir,{recursive:true,force:true});}
});

test("deferred preview scripts run after body parsing and script strings cannot close their container", () => {
  const source=html.replace("</head>",'<script src="app.js" defer></script></head>');
  const preview=previewDocument({"index.html":source,"app.js":"const text = '</script>'; document.body.dataset.ready='yes';"},"index.html","token");
  assert.ok(preview.indexOf("const text")>preview.indexOf("<body>"));
  assert.ok(preview.includes("<\\/script>"));
});
