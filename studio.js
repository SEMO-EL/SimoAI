const $ = id => document.getElementById(id);
let project, files = {}, entry = "index.html", selected = "index.html", dirty = false, job, token, runtimeErrors = [], readyTimer, previewSequence = 0, repairBudget = 0, watching = false, submitting = false;
const starter = '<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Your next idea</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f4f3ee;color:#172b35;font-family:system-ui}main{padding:40px;max-width:520px}small{letter-spacing:3px;color:#5b7e85}h1{font-size:clamp(36px,7vw,68px);letter-spacing:-3px;line-height:1.05}p{line-height:1.8;color:#61727b}</style></head><body><main><small>SIMOAI BUILD STUDIO</small><h1>Make something<br>of your idea.</h1><p>Describe a website, game or useful little tool. Your working project will appear here.</p></main></body></html>';
async function api(path, method = "GET", body) {
  const res = await fetch(path, { method, headers: { "Content-Type":"application/json" }, ...(body ? { body:JSON.stringify(body) } : {}) });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "Request failed.");
  return data;
}
function notice(text = "") { $("notice").textContent = text; }
function activity(who, text) {
  const item=document.createElement("article"), label=document.createElement("strong"), body=document.createElement("span");
  label.textContent=who;body.textContent=text;item.append(label,body);$("activity").append(item);$("activity").scrollTop=$("activity").scrollHeight;
}
function setBusy(value) {
  for (const id of ["buildButton","newProject","rename","addFile","deleteFile","saveVersion","exportProject","fixErrors"]) $(id).disabled=value;
  $("editor").readOnly=value;$("stopBuild").hidden=!value;$("buildProgress").hidden=!value;
  document.querySelectorAll('#projects button,#versions button').forEach(b=>b.disabled=value);
}
function tab(name) {
  for(const type of ["preview","code","history"]){$(type+"Pane").hidden=type!==name;$(type+"Tab").setAttribute("aria-selected",String(type===name));}
}
function syncEditor() { if (Object.hasOwn(files,selected)) files[selected]=$("editor").value; }
function markDirty(value) { dirty=value;$("dirtyState").textContent=value?"Unsaved changes":"Saved"; }
function renderFiles() {
  $("files").replaceChildren();
  for(const name of Object.keys(files)) {
    const button=document.createElement("button");button.textContent=name;button.title=name;button.className=name===selected?"active":"";
    button.onclick=()=>{syncEditor();selected=name;renderFiles();};$("files").append(button);
  }
  $("filename").textContent=selected;$("editor").value=files[selected]||"";
}
function checks() {
  const diagnostics=[...(project?.versions.at(-1).diagnostics||[]),...runtimeErrors];
  $("diagnostics").replaceChildren();
  for(const text of diagnostics){const li=document.createElement("li");li.textContent=text;$("diagnostics").append(li);}
  $("checkCount").textContent=diagnostics.length?`${diagnostics.length} issue${diagnostics.length===1?"":"s"}`:"No syntax/runtime errors";
  $("checkSummary").textContent=dirty?"Unsaved preview · save to check file syntax":"Syntax + runtime checks";
  $("checks").open=diagnostics.length>0;
  $("fixErrors").hidden=!diagnostics.length;return diagnostics;
}
async function refreshList() {
  const list=await api("/api/studio/projects");$("projects").replaceChildren();
  for(const row of list){const b=document.createElement("button");b.textContent=row.title;b.title=row.title;b.className=row.id===project?.id?"active":"";b.disabled=Boolean(job);b.onclick=()=>guard(()=>openProject(row.id));$("projects").append(b);}
}
function versions() {
  $("versions").replaceChildren();
  for(const version of [...project.versions].reverse()){
    const row=document.createElement("article"), info=document.createElement("div"), name=document.createElement("strong"), note=document.createElement("p"), restore=document.createElement("button");
    name.textContent=`Version ${version.revision} · ${new Date(version.date).toLocaleString()}`;note.textContent=version.note;info.append(name,note);restore.textContent=version.revision===project.revision?"Current version":"Restore";restore.disabled=Boolean(job)||version.revision===project.revision;
    restore.onclick=()=>guard(async()=>{if(dirty&&!confirm("Discard unsaved edits and restore this version?"))return;await load(await api(`/api/studio/projects/${project.id}/restore`,"POST",{revision:version.revision,expectedRevision:project.revision}));activity("Studio",`Restored version ${version.revision} as a new version.`);tab("preview");});row.append(info,restore);$("versions").append(row);
  }
}
async function load(data) {
  project=data;files={...data.versions.at(-1).files};entry=data.versions.at(-1).entry;if(!Object.hasOwn(files,selected))selected=entry;
  $("projectTitle").textContent=data.title;document.title=`${data.title} · Build Studio`;markDirty(false);renderFiles();versions();checks();
  history.replaceState(null,"",`studio.html?project=${project.id}`);localStorage.setItem("studio-current",project.id);await refreshList();await preview();
}
async function openProject(id) {
  if(job)return;
  if(dirty&&!confirm("Discard unsaved edits and open another project?"))return;
  $("activity").replaceChildren();notice();repairBudget=0;
  await load(await api(`/api/studio/projects/${id}`));
  const active=localStorage.getItem(`studio-job:${id}`);
  if(active){job=active;setBusy(true);void watch();}
}
async function createProject(imported) {
  if(job)return;
  if(dirty&&!confirm("Discard unsaved edits and start another project?"))return;
  let initial={"index.html":starter};
  if(imported){initial[imported.path]=imported.content;if(imported.path==="styles.css")initial["index.html"]=starter.replace("</head>",'<link rel="stylesheet" href="styles.css"></head>');if(imported.path==="script.js")initial["index.html"]=starter.replace("</body>",'<script src="script.js"></script></body>');if(imported.path==="drawing.svg")initial["index.html"]=starter.replace("</main>",'<img src="drawing.svg" alt="Imported drawing"></main>');}
  $("activity").replaceChildren();repairBudget=0;
  await load(await api("/api/studio/projects","POST",{title:imported?"Imported from chat":"Untitled project",entry:"index.html",files:initial,note:imported?"Imported code from chat":"New project"}));
  if(imported)tab("code");
}
async function save(note="Manual edits") {
  syncEditor();if(!dirty)return;
  const data=await api("/api/studio/projects","POST",{id:project.id,expectedRevision:project.revision,title:project.title,entry,files,note});
  await load(data);notice("Version saved.");
}
async function preview() {
  syncEditor();const seq=++previewSequence;clearTimeout(readyTimer);runtimeErrors=[];token=crypto.randomUUID();
  const result=await api("/api/studio/preview","POST",{files,entry,token});if(seq!==previewSequence)return;
  $("previewLabel").textContent=dirty?"Unsaved preview":`Live preview · version ${project.revision}`;
  tab("preview");
  const previous=$("preview"), frame=document.createElement("iframe");
  frame.id="preview";frame.title="Generated project preview";frame.setAttribute("sandbox","allow-scripts");frame.referrerPolicy="no-referrer";
  frame.classList.toggle("phone",$("viewport").value==="mobile");frame.style.pointerEvents="none";frame.tabIndex=-1;
  previous.replaceWith(frame);frame.srcdoc=result.html;checks();
}
function scheduleRepair() {
  clearTimeout(readyTimer);readyTimer=setTimeout(()=>{
    if(runtimeErrors.length&&repairBudget>0&&$("autoRepair").checked&&!job&&!dirty){repairBudget--;void guard(()=>startBuild("Fix the reported browser errors while preserving the existing design and features.",runtimeErrors,true));}
  },1200);
}
window.addEventListener("message", event=>{
  if(event.source!==$("preview").contentWindow||event.data?.studio!==token)return;
  if(event.data.type==="error"){
    const error=String(event.data.detail).slice(0,1000);if(!runtimeErrors.includes(error)&&runtimeErrors.length<10)runtimeErrors.push(error);checks();scheduleRepair();
  }
  if(event.data.type==="ready") { $("preview").style.pointerEvents="auto";$("preview").tabIndex=0;scheduleRepair(); }
});
async function startBuild(instruction, errors=[], repair=false) {
  if(job||submitting)return;
  submitting=true;setBusy(true);
  try {
  if(dirty)await save("Edits before build");
  notice();if(!repair)repairBudget=$("autoRepair").checked?2:0;
  activity(repair?"Repair":"You",instruction);
  const created=await api(`/api/studio/projects/${project.id}/build`,"POST",{instruction,expectedRevision:project.revision,errors:errors.slice(0,10)});
  job=created.id;localStorage.setItem(`studio-job:${project.id}`,job);setBusy(true);tab("preview");void watch();
  } finally { submitting=false;if(!job)setBusy(false); }
}
async function watch() {
  if(watching)return;watching=true;let failures=0;
  try {
    while(job){
      let status;
      try{status=await api(`/api/jobs/${job}`);failures=0;}catch(error){
        if(++failures>=5){notice("The build could not be reconnected. Your saved version is intact. Reload to retry.");job=undefined;setBusy(false);break;}
        notice("Reconnecting to the local build…");await new Promise(r=>setTimeout(r,2000));continue;
      }
      $("stage").textContent=status.stage;$("elapsed").textContent=`${Math.floor((Date.now()-status.createdAt)/1000)}s${status.studioCharacters ? ` · ${status.studioCharacters.toLocaleString()} characters received` : ""}`;
      if(["complete","error","cancelled"].includes(status.status)){
        const old=job;job=undefined;localStorage.removeItem(`studio-job:${project.id}`);setBusy(false);
        if(status.status==="complete"){
          await load(status.result.project);
          const errors=status.result.diagnostics||[],warnings=status.result.warnings||[];
          activity("Studio",`Saved version ${project.revision}. ${Object.keys(files).length} files. ${errors.length?`${errors.length} issue(s) need review.`:"Syntax checks passed."}${warnings.length?"\n"+warnings.join("\n"):""}`);
          notice(warnings.join(" "));
        }else{repairBudget=0;notice(status.error||"Build stopped. Your last saved version is intact.");activity("Studio",status.error||"Build stopped.");}
        if(job&&job!==old)continue;break;
      }
      await new Promise(r=>setTimeout(r,1000));
    }
  }catch(error){notice(error.message);job=undefined;setBusy(false);}finally{watching=false;}
}
async function guard(fn) { try{await fn();}catch(error){notice(error.message);} }
$("newProject").onclick=()=>guard(()=>createProject());
$("rename").onclick=()=>guard(async()=>{const title=prompt("Project name",project.title);if(!title?.trim())return;syncEditor();await load(await api("/api/studio/projects","POST",{id:project.id,expectedRevision:project.revision,title:title.trim(),files,entry,note:"Renamed project"}));});
for(const name of ["preview","code","history"])$(name+"Tab").onclick=()=>tab(name);
$("editor").oninput=()=>{syncEditor();markDirty(true);repairBudget=0;checks();};
$("editor").onkeydown=event=>{if(event.key==="Tab"){event.preventDefault();const e=event.target; e.setRangeText("  ",e.selectionStart,e.selectionEnd,"end");e.dispatchEvent(new Event("input"));}};
$("saveVersion").onclick=()=>guard(()=>save());
$("previewTab").onclick=()=>guard(preview);
$("refreshPreview").onclick=()=>guard(preview);
$("viewport").onchange=()=>$("preview").classList.toggle("phone",$("viewport").value==="mobile");
$("addFile").onclick=()=>guard(async()=>{syncEditor();const name=prompt("Relative filename, such as styles.css");if(!name)return;if(Object.hasOwn(files,name))throw Error("That file already exists.");files[name]="";selected=name;markDirty(true);renderFiles();});
$("deleteFile").onclick=()=>{if(selected===entry){notice("Keep the HTML entry file. You can replace its contents.");return;}if(confirm(`Delete ${selected} from your draft?`)){delete files[selected];selected=entry;markDirty(true);renderFiles();}};
$("exportProject").onclick=()=>guard(async()=>{if(dirty)await save("Saved for export");const a=document.createElement("a");a.href=window.simoDemo.exportUrl(project);a.download="simoai-project.zip";a.click();});
$("buildForm").onsubmit=event=>{event.preventDefault();const instruction=$("buildPrompt").value.trim();if(instruction)void guard(async()=>{await startBuild(instruction);$("buildPrompt").value="";});};
$("stopBuild").onclick=()=>guard(async()=>{if(job)await api(`/api/jobs/${job}`,"DELETE");});
$("fixErrors").onclick=()=>guard(()=>startBuild("Fix these syntax and browser errors without removing the requested functionality.",checks()));
addEventListener("keydown",event=>{if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==="s"){event.preventDefault();if(!job)void guard(()=>save());}});
addEventListener("beforeunload",event=>{if(dirty){event.preventDefault();event.returnValue="";}});
await guard(async()=>{
  const params=new URLSearchParams(location.search), key=params.get("import");
  if(key){const stored=localStorage.getItem(`studio-import:${key}`);if(stored){await createProject(JSON.parse(stored));localStorage.removeItem(`studio-import:${key}`);return;}}
  const list=await api("/api/studio/projects"), id=params.get("project")||localStorage.getItem("studio-current");
  if(list.some(p=>p.id===id))await openProject(id);else if(list.length)await openProject(list[0].id);else await createProject();
});
