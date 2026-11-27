import * as THREE from 'three';
import {createPosterReader} from './reader.js?v=thread-perf-v1';
import {createLayeredClosedScrapbookModel} from './models/createDiaryModel.js';
import {createBinding} from './binding.js?v=edge-retract-1';
const renderer=new THREE.WebGLRenderer({canvas:document.querySelector('canvas'),antialias:true,preserveDrawingBuffer:true});renderer.setPixelRatio(Math.min(devicePixelRatio,2));renderer.setSize(innerWidth,innerHeight);renderer.outputColorSpace=THREE.SRGBColorSpace;renderer.toneMapping=THREE.NoToneMapping;renderer.shadowMap.enabled=true;renderer.shadowMap.type=THREE.PCFSoftShadowMap;
const scene=new THREE.Scene(),aspect=innerWidth/innerHeight,h=Math.max(1.7,2.1/aspect);
const camera=new THREE.OrthographicCamera(-h*aspect/2,h*aspect/2,h/2,-h/2,.01,20);camera.position.set(0,0,4);camera.lookAt(0,0,0);
const loader=new THREE.TextureLoader(),art=await loader.loadAsync('./assets/locked-cover-colour.png');art.colorSpace=THREE.SRGBColorSpace;art.anisotropy=renderer.capabilities.getMaxAnisotropy();
const repair=await loader.loadAsync('./assets/cover-unbound-repair.png');repair.colorSpace=THREE.SRGBColorSpace;repair.anisotropy=art.anisotropy;
function coverMaterial(){const material=new THREE.MeshBasicMaterial({map:art,toneMapped:false});material.onBeforeCompile=shader=>{
 shader.uniforms.uRepair={value:repair};
 shader.fragmentShader=`uniform sampler2D uRepair;
 float cordDistance(vec2 p,vec2 a,vec2 b){vec2 q=p-a,d=b-a;return length(q-d*clamp(dot(q,d)/dot(d,d),0.,1.));}
 `+shader.fragmentShader;
 shader.fragmentShader=shader.fragmentShader.replace('#include <map_fragment>',`#include <map_fragment>
 vec2 paperUV=vMapUv, p=paperUV*vec2(1.,1.38);
 vec2 stretch=vec2(1.,1.38);
 float d=min(cordDistance(p,vec2(0.,.737)*stretch,vec2(.218,.6407)*stretch),cordDistance(p,vec2(.218,.6407)*stretch,vec2(.436,.5488)*stretch));
 d=min(d,cordDistance(p,vec2(.436,.5488)*stretch,vec2(.654,.4612)*stretch));
 d=min(d,cordDistance(p,vec2(.654,.4612)*stretch,vec2(.872,.378)*stretch));
 d=min(d,cordDistance(p,vec2(0.,.345)*stretch,vec2(.218,.3582)*stretch));
 d=min(d,cordDistance(p,vec2(.218,.3582)*stretch,vec2(.436,.3681)*stretch));
 d=min(d,cordDistance(p,vec2(.436,.3681)*stretch,vec2(.654,.3747)*stretch));
 d=min(d,cordDistance(p,vec2(.654,.3747)*stretch,vec2(.872,.378)*stretch));
 d=min(d,abs(paperUV.x-.868));
 float repairMask=1.-smoothstep(.011,.018,d);
 repairMask=max(repairMask,1.-smoothstep(.027,.038,length((paperUV-vec2(.872,.378))*vec2(1.,1.38))));
 float tails=smoothstep(.85,.87,paperUV.x)*(1.-smoothstep(.035,.06,abs(paperUV.y-.378)));
 repairMask=max(repairMask,tails);
 diffuseColor.rgb=mix(diffuseColor.rgb,texture2D(uRepair,paperUV).rgb,repairMask);
 `);
 };return material;}
const desk=new THREE.Mesh(new THREE.PlaneGeometry(8,5),new THREE.MeshBasicMaterial({color:'#34231e',toneMapped:false}));desk.position.z=-.012;scene.add(desk);
const shadows=new THREE.Mesh(new THREE.PlaneGeometry(8,5),new THREE.ShadowMaterial({opacity:.23}));shadows.position.z=-.01;shadows.receiveShadow=true;scene.add(shadows);
const model=createLayeredClosedScrapbookModel({textureSize:64,castShadow:true,receiveShadow:true});model.updateMatrixWorld(true);
const edge=new THREE.MeshStandardMaterial({color:'#c59798',roughness:.93,metalness:0});
const v=new THREE.Vector3();
for(const [id,m] of Object.entries(model.userData.sculptRuntime.meshes)){
 if(id==='clip-wire'){m.visible=false;continue;} // Keep the exact approved clip appearance in this colour proof.
 const p=m.geometry.attributes.position,uv=[];
 for(let i=0;i<p.count;i++){v.fromBufferAttribute(p,i).applyMatrix4(m.matrixWorld);uv.push(v.x+.5,v.y/1.52+.5);}
 m.geometry.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2));
 m.material=[coverMaterial(),id==='page-block'?new THREE.MeshStandardMaterial({color:'#e4cbb0',roughness:1}):edge];
}
model.scale.y=1.38/1.52;model.position.x=-.12;scene.add(model);
const curlParts=[];
for(const [id,m] of Object.entries(model.userData.sculptRuntime.meshes)){
 if(!['root','page-block','spine','clip-wire'].includes(id))curlParts.push({mesh:m,base:new Float32Array(m.geometry.attributes.position.array)});
}
let curlAmount=0;
function liftCover(amount){if(Math.abs(amount-curlAmount)<.0001)return;curlAmount=amount;
 for(const {mesh,base} of curlParts){const pos=mesh.geometry.attributes.position,uv=mesh.geometry.attributes.uv;
  for(let i=0;i<pos.count;i++){const x=uv.getX(i)-.5,y=(uv.getY(i)-.5)*1.52,freeEdge=THREE.MathUtils.smoothstep(x,.25,.50),corner=THREE.MathUtils.smoothstep(Math.abs(y),.44,.75),bend=freeEdge*freeEdge*corner*amount;
   pos.setXYZ(i,base[i*3]-.008*bend,base[i*3+1]-Math.sign(y)*.004*bend,base[i*3+2]+.033*bend);
  }
  pos.needsUpdate=true;mesh.geometry.computeVertexNormals();mesh.geometry.computeBoundingSphere();
 }
}
const scissorsImage=await loader.loadAsync('./assets/scissors-reference.png');scissorsImage.colorSpace=THREE.SRGBColorSpace;scissorsImage.repeat.set(390/730,915/1010);scissorsImage.offset.set(175/730,47/1010);
const splitUniform={value:0};
function makeScissorsMaterial(splitBody=false){
 const material=new THREE.MeshBasicMaterial({map:scissorsImage,transparent:true,toneMapped:false,side:THREE.DoubleSide});
 material.onBeforeCompile=shader=>{shader.uniforms.uSplit=splitBody?splitUniform:{value:0};shader.fragmentShader='uniform float uSplit;\n'+shader.fragmentShader;shader.fragmentShader=shader.fragmentShader.replace('#include <map_fragment>',`#include <map_fragment>
  if (min(diffuseColor.r,min(diffuseColor.g,diffuseColor.b)) > .86) discard;
  if (uSplit>.5 && vMapUv.y>.5) discard;
  float silverValue=dot(diffuseColor.rgb,vec3(.2126,.7152,.0722));
  diffuseColor.rgb=mix(vec3(.065,.044,.021),vec3(.64,.49,.26),pow(clamp(silverValue,0.,1.),.9));
 `);};material.customProgramCacheKey=()=>splitBody?'yellow-scissors-body':'yellow-scissors-blade';return material;
}
const scissors=new THREE.Mesh(new THREE.PlaneGeometry(.35,.82),makeScissorsMaterial(true));scissors.position.set(.79,.04,.08);scissors.rotation.z=.25;scissors.scale.setScalar(.9);scene.add(scissors);
const blades=[];
for(let i=0;i<2;i++){
 const pivot=new THREE.Group(),geometry=new THREE.PlaneGeometry(.35,.41),uv=geometry.attributes.uv;
 for(let j=0;j<uv.count;j++)uv.setY(j,.5+uv.getY(j)*.5);
 const blade=new THREE.Mesh(geometry,makeScissorsMaterial());blade.position.set(0,.205,.0005+i*.0001);pivot.add(blade);pivot.visible=false;scissors.add(pivot);blades.push(pivot);
}
const key=new THREE.DirectionalLight('#fff4e7',2);key.position.set(-2,3,5);key.castShadow=true;key.shadow.mapSize.set(2048,2048);key.shadow.camera.left=-2;key.shadow.camera.right=2;key.shadow.camera.top=2;key.shadow.camera.bottom=-2;key.shadow.bias=-.0001;key.shadow.normalBias=.002;key.shadow.radius=5;scene.add(key,new THREE.AmbientLight('#fff6ec',1));
const home=scissors.position.clone(),homeAngle=scissors.rotation.z;
let held=false,dragged=false,press=null,returning=false,lastTime=0,cutStarted=null,cutDone=false,cutPoint=null;
const binding=createBinding(scene);
const restart=document.getElementById("restart");
const target=scissors.position.clone(),velocity=new THREE.Vector2(),grabOffset=new THREE.Vector2(),ray=new THREE.Raycaster(),ndc=new THREE.Vector2(),surface=new THREE.Plane(new THREE.Vector3(0,0,1),-.08),point=new THREE.Vector3();
const canvas=renderer.domElement;canvas.style.touchAction='none';canvas.setAttribute('aria-label','拿起剪刀，点击红线或拖到红线上松手，剪断全部绑线；Escape 放回剪刀');canvas.tabIndex=0;
function pointerWorld(e){ndc.set(e.clientX/innerWidth*2-1,-e.clientY/innerHeight*2+1);ray.setFromCamera(ndc,camera);ray.ray.intersectPlane(surface,point);return point;}
function setCursor(e){if(reader?.active)return;if(held){canvas.style.cursor='grabbing';return;}pointerWorld(e);canvas.style.cursor=ray.intersectObject(scissors).length?'grab':'default';}
function attemptCut(p){
 if(!held||cutStarted!==null||cutDone||!binding.hit(p))return false;
 held=false;press=null;returning=false;cutStarted=performance.now();cutPoint=p.clone();
 // Position the tip at the selected binding before the closing stroke.
 const tip=new THREE.Vector2(-Math.sin(homeAngle)*.288,Math.cos(homeAngle)*.288);
 target.set(p.x-tip.x,p.y-tip.y,.16);velocity.set(0,0);canvas.style.cursor='default';return true;
}
canvas.addEventListener('pointerdown',e=>{if(reader?.active)return;if(e.button!==0||cutStarted!==null)return;canvas.focus();pointerWorld(e);if(held){if(attemptCut(point.clone()))return;held=false;press=null;return;}if(!ray.intersectObject(scissors).length)return;held=true;returning=false;dragged=false;press={x:e.clientX,y:e.clientY};grabOffset.set(scissors.position.x-point.x,scissors.position.y-point.y);target.copy(scissors.position);canvas.setPointerCapture(e.pointerId);canvas.style.cursor='grabbing';});
canvas.addEventListener('pointermove',e=>{if(reader?.active)return;pointerWorld(e);if(held){if(press&&Math.hypot(e.clientX-press.x,e.clientY-press.y)>5)dragged=true;target.x=THREE.MathUtils.clamp(point.x+grabOffset.x,camera.left+.15,camera.right-.15);target.y=THREE.MathUtils.clamp(point.y+grabOffset.y,-.65,.65);}setCursor(e);});
canvas.addEventListener('pointerup',e=>{if(reader?.active)return;pointerWorld(e);if(press&&dragged){if(!attemptCut(point.clone())){held=false;press=null;}}if(canvas.hasPointerCapture(e.pointerId))canvas.releasePointerCapture(e.pointerId);setCursor(e);});
function returnHome(){held=false;press=null;returning=true;target.copy(home);canvas.style.cursor='default';}
canvas.addEventListener('pointercancel',()=>{if(cutStarted===null)returnHome();});canvas.addEventListener('keydown',e=>{if(e.key==='Escape'&&cutStarted===null)returnHome();});
restart.addEventListener('click',()=>{reader?.reset();const ar=innerWidth/innerHeight,hh=Math.max(1.7,2.1/ar);camera.left=-hh*ar/2;camera.right=hh*ar/2;camera.top=hh/2;camera.bottom=-hh/2;camera.updateProjectionMatrix();binding.reset();liftCover(0);cutDone=false;cutStarted=null;restart.hidden=true;returnHome();});
let reader=null;
reader=await createPosterReader({renderer,scene,camera,coverTexture:repair,onEnter:()=>{model.visible=false;scissors.visible=false;restart.hidden=false;},onExit:()=>{model.visible=true;scissors.visible=true;}});
function frame(ms){const dt=Math.min((ms-lastTime)/1000||1/60,.025);lastTime=ms;
 if(cutStarted!==null){const elapsed=(ms-cutStarted)/1000;
  if(elapsed>.12&&elapsed<.45){splitUniform.value=1;for(let i=0;i<2;i++){blades[i].visible=true;const t=THREE.MathUtils.clamp((elapsed-.12)/.24,0,1);blades[i].rotation.z=(i?1:-1)*.13*(1-t*t);}}
  if(elapsed>=.36&&!cutDone){binding.cut(ms,cutPoint);cutDone=true;canvas.dataset.cutCount='1';}
  if(elapsed>.47){splitUniform.value=0;blades.forEach(b=>b.visible=false);}
  if(elapsed>.65&&!returning)returnHome();
  if(elapsed>1.75){cutStarted=null;restart.hidden=false;reader.enter(ms);}
 }
 binding.update(ms);
 if(cutDone)liftCover(THREE.MathUtils.smoothstep(binding.elapsed,.50,1.30));
 const omega=held?21:17,damping=held?.85:.92;
 for(const axis of ['x','y']){velocity[axis]+=((target[axis]-scissors.position[axis])*omega*omega-2*damping*omega*velocity[axis])*dt;scissors.position[axis]+=velocity[axis]*dt;}
 scissors.position.z=THREE.MathUtils.damp(scissors.position.z,(held||cutStarted!==null&&!returning)?.16:.08,16,dt);
 scissors.rotation.z=THREE.MathUtils.damp(scissors.rotation.z,homeAngle+THREE.MathUtils.clamp(-velocity.x*.065,-.09,.09),15,dt);
 if(returning&&scissors.position.distanceTo(home)<.002&&velocity.length()<.01){scissors.position.copy(home);scissors.rotation.z=homeAngle;returning=false;}
 canvas.dataset.dragState=cutStarted!==null?'cutting':held?'held':returning?'returning':'resting';canvas.dataset.bindingVisible=String(binding.visible);canvas.dataset.bindingPhase=binding.phase;canvas.dataset.coverCurl=curlAmount.toFixed(4);canvas.dataset.cutDone=String(cutDone);canvas.dataset.objectX=scissors.position.x.toFixed(4);canvas.dataset.objectY=scissors.position.y.toFixed(4);canvas.dataset.objectZ=scissors.position.z.toFixed(4);
 reader.tick(ms);renderer.render(scene,camera);requestAnimationFrame(frame);
}requestAnimationFrame(frame);
window.__OPENING_REVIEW__={bindingStats:()=>binding.stats()};
window.__READER_REVIEW__={get active(){return reader.active;},get page(){return reader.book.page;},get turning(){return reader.book.turning;}};
window.__COLOUR_PROOF_READY__=true;
window.addEventListener('resize',()=>{const ar=innerWidth/innerHeight,hh=reader.active?Math.max(1.72,2.22/ar):Math.max(1.7,2.1/ar);camera.left=-hh*ar/2;camera.right=hh*ar/2;camera.top=hh/2;camera.bottom=-hh/2;camera.updateProjectionMatrix();renderer.setSize(innerWidth,innerHeight);});
