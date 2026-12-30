import { readFile, writeFile, mkdir, readdir, stat } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { DUST_OLLAMA_URL } from './ollama.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const output = join(root, 'outputs/3d');
const comfyModels = join(process.env.LOCALAPPDATA || '', 'Comfy-Desktop/ComfyUI-Installs/ComfyUI/ComfyUI/models');
const python = join(process.env.LOCALAPPDATA || '', 'Comfy-Desktop/ComfyUI-Installs/ComfyUI/ComfyUI/.venv/Scripts/python.exe');
const dustModel = 'simoai-dust:9b-q5_k_m';
const validId = /^[a-f0-9-]{36}$/;

async function exists(path, size = 1) { return stat(path).then(s => s.isFile() && s.size >= size, () => false); }
export async function threeDStatus() {
  const manifest = await readFile(join(root, 'outputs/3d-install/TRELLIS.2-4B.json'), 'utf8').then(JSON.parse, () => null);
  const required = manifest?.siblings.filter(f => (f.rfilename === 'pipeline.json' || /^ckpts\/.*\.(safetensors|json)$/.test(f.rfilename)) && !f.rfilename.includes('tex_enc_')) || [];
  const missing = [];
  for (const f of required) if (!await exists(join(comfyModels, 'trellis2', f.rfilename), f.size)) missing.push(f.rfilename);
  if (!await exists(join(comfyModels, 'trellis2/ckpts/ss_dec_conv3d_16l8_fp16.safetensors'))) missing.push('sparse structure decoder');
  const dino = await exists(join(comfyModels, 'dinov3/model.safetensors'), 1212559808);
  if (!dino) missing.push('DINOv3');
  const bgCache = join(comfyModels,'birefnet/models--ZhengPeng7--BiRefNet');
  const bgRevision = await readFile(join(bgCache,'refs/main'),'utf8').catch(()=>'');
  if(!/^[a-f0-9]{40}$/.test(bgRevision) || !await exists(join(bgCache,'snapshots',bgRevision,'model.safetensors'),444473596)) missing.push('BiRefNet background removal');
  const tags = await fetch(`${DUST_OLLAMA_URL}/api/tags`, {signal: AbortSignal.timeout(2000)}).then(r => r.json(), () => ({}));
  return {dust: {ready: Boolean(tags.models?.some(m => m.name === dustModel)), name: 'Dust 9B · Q5_K_M'},
    trellis: {ready: Boolean(manifest) && missing.length === 0, name: 'TRELLIS.2 · 4B', dino, missing}};
}

export async function threeDRoute(req, res, {sendJson, readJsonBody, jobs, voiceActive, port}) {
  const url = new URL(req.url, `http://localhost:${port}`);
  if (!url.pathname.startsWith('/api/3d') && !url.pathname.startsWith('/vendor/three/')) return false;
  const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
  if (!hosts.includes(req.headers.host) || req.headers['sec-fetch-site'] === 'cross-site' ||
      (req.headers.origin && !hosts.map(h => `http://${h}`).includes(req.headers.origin))) {
    sendJson(res, 403, {error:'Open 3D Studio from SimoAI.'}); return true;
  }
  if (url.pathname.startsWith('/vendor/three/') && req.method === 'GET') {
    const path = url.pathname.slice('/vendor/three/'.length);
    if (!/^(?:build|examples\/jsm)\/[a-zA-Z0-9_./-]+\.js$/.test(path) || path.includes('..')) { sendJson(res,404,{}); return true; }
    const bytes = await readFile(join(root, 'runtime/three/node_modules/three',path));
    res.writeHead(200, {'Content-Type':'text/javascript; charset=utf-8','Cache-Control':'public, max-age=86400'}); res.end(bytes); return true;
  }
  if (url.pathname === '/api/3d/status' && req.method === 'GET') sendJson(res,200,await threeDStatus());
  else if (url.pathname === '/api/3d/models' && req.method === 'GET') {
    await mkdir(output,{recursive:true});
    const items = await Promise.all((await readdir(output)).filter(n=>validId.test(n)).map(n=>readFile(join(output,n,'meta.json'),'utf8').then(JSON.parse,()=>null)));
    sendJson(res,200,items.filter(Boolean).sort((a,b)=>b.created.localeCompare(a.created)));
  } else if (url.pathname === '/api/3d/generate' && req.method === 'POST') {
    if (voiceActive()) { sendJson(res,409,{error:'End the voice conversation before generating 3D.'}); return true; }
    const body = await readJsonBody(req);
    if (!['dust','trellis'].includes(body.engine) || typeof body.prompt !== 'string' || body.prompt.length > 4000 ||
        !Array.isArray(body.images) || body.images.length > (body.engine === 'dust' ? 4 : 1) ||
        body.images.some(s=>typeof s!=='string' || !/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(s) || s.length>14*1024*1024) ||
        (body.engine === 'dust' && !body.prompt.trim() && !body.images.length) || (body.engine === 'trellis' && body.images.length !== 1)) {
      sendJson(res,400,{error:'Choose a model and provide a description (Dust) or object image (TRELLIS). Up to four images for Dust; PNG, JPEG or WebP only.'}); return true;
    }
    const status = await threeDStatus();
    if (!status[body.engine].ready) { sendJson(res,409,{error:'Model files are still downloading. Check model status below.'}); return true; }
    sendJson(res,202,jobs.create({operation:'3d',engine:body.engine,prompt:body.prompt,images:body.images,
      quality:body.quality==='quality'?'quality':'fast',texture:body.texture!==false,removeBackground:body.removeBackground!==false}));
  } else {
    const match = url.pathname.match(/^\/api\/3d\/models\/([a-f0-9-]{36})\/(model\.glb|program\.py)$/);
    if (!match || req.method !== 'GET') sendJson(res,404,{error:'3D route not found.'});
    else {
      const bytes = await readFile(join(output,match[1],match[2]));
      res.writeHead(200,{'Content-Type':match[2].endsWith('.glb')?'model/gltf-binary':'text/plain; charset=utf-8',
        'Content-Disposition':`${url.searchParams.has('download')?'attachment':'inline'}; filename="${match[2]}"`,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(bytes);
    }
  }
  return true;
}

export async function generate3D(body, context, deps) {
  const id=randomUUID(), folder=join(output,id), created=new Date().toISOString();
  await mkdir(folder,{recursive:true});
  const meta={id,engine:body.engine,title:(body.prompt.trim() || 'Image to 3D').slice(0,90),created,state:'running'};
  if(body.engine==='trellis')meta.settings={resolution:body.quality==='quality'?'1024_cascade':'512',remesh:true,targetFaces:500000,removeBackground:body.removeBackground!==false};
  const save=()=>writeFile(join(folder,'meta.json'),JSON.stringify(meta));
  await save();
  try {
    if(body.engine==='dust') await generateDust(body,context,deps,folder);
    else {await generateTrellis(body,context,deps,folder,id);await normalizeTrellisGlb(join(folder,'model.glb'));meta.upAxis='y';}
    const bytes=await readFile(join(folder,'model.glb'));
    if(bytes.length<20 || bytes.subarray(0,4).toString()!=='glTF') throw new Error('No valid 3D model was exported.');
    Object.assign(meta,{state:'complete',bytes:bytes.length,model:`/api/3d/models/${id}/model.glb`,
      ...(body.engine==='dust'?{program:`/api/3d/models/${id}/program.py`}:{})});
    await save();return meta;
  } catch(error) { Object.assign(meta,{state:context.signal.aborted?'cancelled':'error',error:error.message});await save();throw error; }
}

// TRELLIS/trimesh exports Z-up coordinates. GLB viewers expect Y-up.
// Rotate the scene root instead of rebuilding geometry or changing its textures.
export async function normalizeTrellisGlb(path) {
  const bytes=await readFile(path);
  if(bytes.subarray(0,4).toString()!=='glTF' || bytes.readUInt32LE(4)!==2 || bytes.readUInt32LE(16)!==0x4e4f534a)throw new Error('Invalid TRELLIS GLB.');
  const length=bytes.readUInt32LE(12),document=JSON.parse(bytes.subarray(20,20+length).toString());
  if(document.asset?.extras?.simoaiUpAxis==='y' && document.asset?.extras?.simoaiUvCorrected)return;
  document.nodes||=[];
  if(document.asset?.extras?.simoaiUpAxis!=='y')for(const scene of document.scenes||[]){const root=document.nodes.length;document.nodes.push({name:'SimoAI Z-up to Y-up',rotation:[-Math.SQRT1_2,0,0,Math.SQRT1_2],children:scene.nodes||[]});scene.nodes=[root];}
  const rest=Buffer.from(bytes.subarray(20+length));
  // Match TRELLIS's native exporter: its rasterized UV atlas needs V flipped.
  if(!document.asset?.extras?.simoaiUvCorrected){
    const seen=new Set();
    for(const mesh of document.meshes||[])for(const primitive of mesh.primitives||[]){
      const index=primitive.attributes?.TEXCOORD_0;if(index===undefined||seen.has(index))continue;seen.add(index);
      const accessor=document.accessors[index],view=document.bufferViews[accessor.bufferView];
      if(accessor.type!=='VEC2'||accessor.componentType!==5126||accessor.sparse||view.buffer!==0)throw new Error('Unsupported TRELLIS UV layout.');
      const start=8+(view.byteOffset||0)+(accessor.byteOffset||0),stride=view.byteStride||8;
      if(start+(accessor.count-1)*stride+8>rest.length)throw new Error('Invalid TRELLIS UV buffer.');
      for(let i=0;i<accessor.count;i++){const offset=start+i*stride+4;rest.writeFloatLE(1-rest.readFloatLE(offset),offset);}
      if(accessor.min&&accessor.max){const lo=accessor.min[1];accessor.min[1]=1-accessor.max[1];accessor.max[1]=1-lo;}
    }
  }
  document.asset.extras={...document.asset.extras,simoaiUpAxis:'y',simoaiUvCorrected:true};
  const json=Buffer.from(JSON.stringify(document)),padded=Buffer.alloc(Math.ceil(json.length/4)*4,0x20);json.copy(padded);
  const header=Buffer.from(bytes.subarray(0,20));header.writeUInt32LE(20+padded.length+rest.length,8);header.writeUInt32LE(padded.length,12);
  await writeFile(path,Buffer.concat([header,padded,rest]));
}

async function generateDust(body,{signal,report},deps,folder) {
  await deps.prepareOllama(signal);
  const model=body.images.length?dustModel:`${dustModel}-text`;
  report('Dust 9B is designing the 3D object');
  const header='{"task":"generate","lang":"sand3d","version":"1.x.x","form":"parts","joints":false}';
  const user={role:'user',content:header+(body.images.length?'':'\n\n'+body.prompt),
    ...(body.images.length?{images:body.images.map(i=>i.split(',')[1])}:{})};
  let code='', pending='', lastProgress=0;
  try {
    const response=await fetch(`${DUST_OLLAMA_URL}/api/chat`,{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({model,messages:[{role:'system',content:'You are a Sandflow 3D model.'},user],
        stream:true,think:false,keep_alive:0,options:{temperature:0,num_ctx:16384,num_predict:12000}}),
      signal:AbortSignal.any([signal,AbortSignal.timeout(20*60*1000)])});
    if(!response.ok) throw new Error(`Dust: ${(await response.text()).slice(0,500)}`);
    const decoder=new TextDecoder();let done=false,reason='';
    for await(const bytes of response.body) {
      pending+=decoder.decode(bytes,{stream:true});const lines=pending.split('\n');pending=lines.pop();
      for(const line of lines) {if(!line.trim())continue;const event=JSON.parse(line);if(event.error)throw new Error(event.error);
        code+=event.message?.content||'';if(event.done){done=true;reason=event.done_reason;}}
      if(code.length>500000)throw new Error('Dust program exceeded the size limit.');
      if(Date.now()-lastProgress>1000){lastProgress=Date.now();report(`Dust is writing the 3D design · ${Math.round(code.length/4).toLocaleString()} estimated tokens`);}
    }
    if(pending.trim()){const event=JSON.parse(pending);if(event.error)throw new Error(event.error);code+=event.message?.content||'';done||=event.done;reason=event.done_reason||reason;}
    if(!done || reason==='length') throw new Error('Dust’s design was cut off. Try a simpler object description.');
  } finally {await fetch(`${DUST_OLLAMA_URL}/api/generate`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({model,keep_alive:0}),signal:AbortSignal.timeout(15000)}).catch(()=>{});}
  if(!code.trim())throw new Error('Dust returned an empty design.');
  await writeFile(join(folder,'program.py'),code);
  report('Building the mesh with Sand3D');
  await runExecutor(folder,signal);
}

function runExecutor(folder,signal) {
  signal.throwIfAborted();
  return new Promise((resolve,reject)=>{
    const log=createWriteStream(join(folder,'executor.log'));
    const child=spawn(python,[join(root,'scripts/dust-execute.py'),folder],{windowsHide:true,stdio:['ignore','pipe','pipe']});
    child.stdout.pipe(log,{end:false});child.stderr.pipe(log,{end:false});
    const kill=()=>{if(child.pid)spawn('taskkill',['/PID',String(child.pid),'/T','/F'],{windowsHide:true,stdio:'ignore'});};
    const timer=setTimeout(kill,6*60*1000);signal.addEventListener('abort',kill,{once:true});
    const cleanup=()=>{clearTimeout(timer);signal.removeEventListener('abort',kill);log.end();};
    child.once('error',e=>{cleanup();reject(e);});
    child.once('exit',async code=>{cleanup();if(signal.aborted)return reject(signal.reason);
      if(code===0)return resolve();
      const result=await readFile(join(folder,'execution.json'),'utf8').then(JSON.parse,()=>null);
      reject(new Error(result?.error || 'Sand3D could not build this object. Try a simpler prompt.'));});
  });
}

async function generateTrellis(body,{signal,report},deps,folder,id) {
  await deps.waitForLocalComfyUI(signal,report);await deps.prepareComfy(signal);
  const image=await deps.uploadWanImage(body.images[0],signal), quality=body.quality==='quality';
  const workflow={
    '1':{class_type:'LoadImage',inputs:{image}},
    '2':{class_type:'InvertMask',inputs:{mask:['1',1]}},
    '3':{class_type:'LoadTrellis2Models',inputs:{resolution:quality?'1024_cascade':'512',precision:'bf16',attn_backend:'sdpa'}},
    '4':{class_type:'Trellis2GetConditioning',inputs:{model_config:['3',0],image:['1',0],mask:['2',0],background_color:'white'}},
    '5':{class_type:'Trellis2ImageToShape',inputs:{model_config:['3',0],conditioning:['4',0],seed:42,
      ss_guidance_strength:6.5,ss_guidance_rescale:0.05,ss_sampling_steps:12,shape_guidance_strength:6.5,
      shape_guidance_rescale:0.05,shape_sampling_steps:12,max_tokens:24576}},
    // Direct simplification of the decoder's multi-million-face thin surfaces
    // can erase whole panels. Remesh before simplification and keep small parts.
    '6':{class_type:'Trellis2ProcessMesh',inputs:{trimesh:['5',0],remesh:'on','remesh.remesh_band':1,
      'remesh.remove_inner_faces':false,target_face_count:500000,floater_threshold:0,weld_vertices:true,weld_digits:6}},
    '9':{class_type:'GeomPackSaveMesh',inputs:{trimesh:['6',0],file_path:join(folder,'model.glb').replaceAll('\\','/'),format:'glb'}}
  };
  if(body.removeBackground!==false) {
    workflow['10']={class_type:'Trellis2RemoveBackground',inputs:{image:['1',0],low_vram:true}};
    workflow['4'].inputs.image=['10',0];workflow['4'].inputs.mask=['10',1];
  }
  if(body.texture) {
    workflow['7']={class_type:'Trellis2ShapeToTexturedMesh',inputs:{model_config:['3',0],conditioning:['4',0],
      shape_slat:['5',1],subs:['5',2],seed:42,tex_guidance_strength:3,tex_guidance_rescale:0.2,tex_sampling_steps:12}};
    workflow['8']={class_type:'Trellis2RasterizePBR',inputs:{trimesh:['6',0],voxelgrid:['7',0],original_mesh:['5',0],texture_size:quality?2048:1024}};
    workflow['9'].inputs.trimesh=['8',0];
  }
  report('TRELLIS.2 is reconstructing the object');
  const submitted=await deps.comfyRequest('/prompt',{method:'POST',body:JSON.stringify({prompt:workflow,client_id:`simoai-3d-${id}`}),signal});
  if(!submitted.prompt_id)throw new Error('TRELLIS did not return a generation ID.');
  const promptId=submitted.prompt_id;
  try {
    const deadline=Date.now()+45*60*1000;
    while(Date.now()<deadline){
      await delay(1800,undefined,{signal});
      const history=await deps.comfyRequest(`/history/${promptId}`,{signal});const result=history[promptId];
      if(result?.status?.status_str==='error')throw new Error(result.status.messages?.map(m=>m[1]?.exception_message).filter(Boolean).join('\n')||'TRELLIS generation failed.');
      if(result?.status?.completed){if(!await exists(join(folder,'model.glb')))throw new Error('TRELLIS completed without exporting a model.');return;}
      report('TRELLIS.2 is reconstructing and texturing the mesh');
    }
    throw new Error('TRELLIS generation timed out. Try the 512 preset.');
  } catch(error) {
    await deps.comfyRequest('/queue',{method:'POST',body:JSON.stringify({delete:[promptId]})}).catch(()=>{});
    const queue=await deps.comfyRequest('/queue').catch(()=>({}));
    if(queue.queue_running?.some(e=>e[1]===promptId))await deps.comfyRequest('/interrupt',{method:'POST',body:'{}'}).catch(()=>{});
    throw error;
  } finally {await deps.releaseIdleComfy().catch(()=>{});}
}
