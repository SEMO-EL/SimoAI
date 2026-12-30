import * as THREE from 'three';
import {OrbitControls} from 'three/addons/controls/OrbitControls.js';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
const $=id=>document.getElementById(id);
let images=[],status={},activeJob=null,object=null,loadSequence=0;
const container=$('viewport'),scene=new THREE.Scene(),camera=new THREE.PerspectiveCamera(40,1,.01,1000);
const renderer=new THREE.WebGLRenderer({antialias:true,alpha:true});renderer.setPixelRatio(Math.min(devicePixelRatio,2));renderer.outputColorSpace=THREE.SRGBColorSpace;container.append(renderer.domElement);
const controls=new OrbitControls(camera,renderer.domElement);controls.enableDamping=false;
scene.add(new THREE.HemisphereLight(0xe1f5ff,0x526379,3));
for(const [x,y,z,intensity] of [[3,5,3,3],[-3,2,-3,2]]){const light=new THREE.DirectionalLight(0xffffff,intensity);light.position.set(x,y,z);scene.add(light);}
const grid=new THREE.GridHelper(6,30,0x396071,0x223b50);scene.add(grid);
const render=()=>renderer.render(scene,camera);controls.addEventListener('change',render);
new ResizeObserver(()=>{const w=container.clientWidth,h=container.clientHeight;renderer.setSize(w,h);camera.aspect=w/h;camera.updateProjectionMatrix();render();}).observe(container);
function reset(){camera.position.set(2.3,1.7,2.7);controls.target.set(0,.7,0);controls.update();render();}
reset();$('reset').onclick=reset;
async function api(path,options){const r=await fetch(path,options);const data=await r.json();if(!r.ok)throw new Error(data.error||`Request failed: ${r.status}`);return data;}
function notice(text){$('error').textContent=text;}
function update(){const dust=$('engine').value==='dust';$('trellisSettings').hidden=dust;$('prompt').disabled=!dust||images.length>0;
  $('images').multiple=dust;$('hint').textContent=dust?'Describe an object, or use up to 4 views of the same object. Images replace the description.':'Use one centered object image. Automatic background removal is enabled; turn it off to preserve an existing transparent cutout.';
  const s=status[$('engine').value];$('availability').textContent=!s?'Checking models…':s.ready?'● Recorded demo: saved results only':dust?'Dust is not available. Check that SimoAI’s Ollama service is running.':`Downloading model files · ${s.missing?.length||0} remaining${s.dino?' · DINO installed':''}`;
  $('submit').disabled=Boolean(activeJob)||!s?.ready;$('stop').hidden=!activeJob;$('engine').disabled=Boolean(activeJob);$('images').disabled=Boolean(activeJob);$('clearImages').hidden=!images.length;
}
$('engine').onchange=()=>{images=[];$('images').value='';drawImages();update();};
function drawImages(){$('thumbnails').replaceChildren(...images.map(src=>{const img=new Image();img.src=src;img.alt='Input object view';return img;}));update();}
async function addFiles(files){try{const max=$('engine').value==='dust'?4:1;if(files.length>max)throw new Error(`Choose at most ${max} image${max>1?'s':''}.`);images=[];
  for(const file of files){if(!['image/png','image/jpeg','image/webp'].includes(file.type)||file.size>10*1024*1024)throw new Error('Use PNG, JPEG or WebP images smaller than 10 MB.');
    const src=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=reject;reader.readAsDataURL(file);});
    const img=await new Promise((resolve,reject)=>{const i=new Image();i.onload=()=>resolve(i);i.onerror=reject;i.src=src;});
    const scale=Math.min(1,($('engine').value==='dust'?512:1536)/Math.max(img.width,img.height));const canvas=document.createElement('canvas');canvas.width=Math.max(32,Math.round(img.width*scale/32)*32);canvas.height=Math.max(32,Math.round(img.height*scale/32)*32);const ctx=canvas.getContext('2d');
    if($('engine').value==='dust'){ctx.fillStyle='white';ctx.fillRect(0,0,canvas.width,canvas.height);}ctx.drawImage(img,0,0,canvas.width,canvas.height);images.push(canvas.toDataURL('image/png'));}
  notice('');drawImages();}catch(e){images=[];drawImages();notice(e.message);}}
$('images').onchange=()=>addFiles([...$('images').files]);$('clearImages').onclick=()=>{images=[];$('images').value='';drawImages();};
for(const event of ['dragover','dragleave','drop'])$('drop').addEventListener(event,e=>{e.preventDefault();$('drop').classList.toggle('dragging',event==='dragover');if(event==='drop'&&!activeJob)addFiles([...e.dataTransfer.files]);});
async function show(item){const seq=++loadSequence;$('title').textContent=item.title;$('progress').textContent='Loading 3D preview…';notice('');
  try{const gltf=await new GLTFLoader().loadAsync(item.model);if(seq!==loadSequence){dispose(gltf.scene);return;}
    if(object){scene.remove(object);dispose(object);}object=gltf.scene;const box=new THREE.Box3().setFromObject(object),size=box.getSize(new THREE.Vector3()),center=box.getCenter(new THREE.Vector3());const factor=2/Math.max(size.x,size.y,size.z,.0001);object.scale.multiplyScalar(factor);object.position.sub(center.multiplyScalar(factor));object.position.y+=size.y*factor/2;scene.add(object);$('empty').hidden=true;reset();
    $('download').href=item.model+'?download=1';$('download').hidden=false;$('program').hidden=!item.program;if(item.program)$('program').href=item.program+'?download=1';$('progress').textContent=`${item.engine==='dust'?'Dust 9B':'TRELLIS.2'} · ${(item.bytes/1024/1024).toFixed(1)} MB · saved locally`;
  }catch(e){if(seq===loadSequence)notice('Could not load the 3D preview: '+e.message);}}
function dispose(obj){obj.traverse(n=>{n.geometry?.dispose();for(const m of Array.isArray(n.material)?n.material:n.material?[n.material]:[]){for(const value of Object.values(m))if(value?.isTexture)value.dispose();m.dispose();}});}
async function history(){const items=await api('/api/3d/models');$('history').replaceChildren(...items.map(item=>{const b=document.createElement('button');b.textContent=item.title;const s=document.createElement('small');s.textContent=`${item.engine==='dust'?'Dust Q5_K_M':'TRELLIS.2'} · ${item.state}`;b.append(s);b.disabled=item.state!=='complete';b.onclick=()=>show(item);return b;}));}
async function poll(id){try{while(activeJob===id){const job=await api('/api/jobs/'+id);$('progress').textContent=job.progress||job.stage||job.status;
    if(job.status==='complete'){activeJob=null;localStorage.removeItem('simoai-3d-job');await show(job.result);await history();break;}
    if(['error','cancelled'].includes(job.status)){throw new Error(job.error||'Generation cancelled.');}
    await new Promise(r=>setTimeout(r,1500));}}
  catch(e){notice(e.message);activeJob=null;localStorage.removeItem('simoai-3d-job');await history().catch(()=>{});}finally{update();}}
$('generate').onsubmit=async e=>{e.preventDefault();if(activeJob)return;notice('');try{const job=await api('/api/3d/generate',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({engine:$('engine').value,prompt:$('prompt').value,images,quality:$('quality').value,texture:$('texture').checked,removeBackground:$('removeBackground').checked})});activeJob=job.id;localStorage.setItem('simoai-3d-job',job.id);update();await poll(job.id);}catch(err){notice(err.message);update();}};
$('stop').onclick=async()=>{if(activeJob)try{await api('/api/jobs/'+activeJob,{method:'DELETE'});}catch(e){notice(e.message);}};
async function refreshStatus(){try{status=await api('/api/3d/status');update();}catch(e){notice(e.message);}}
await refreshStatus();await history().catch(e=>notice(e.message));setInterval(refreshStatus,20000);
const saved=localStorage.getItem('simoai-3d-job');if(saved){activeJob=saved;update();poll(saved);}
