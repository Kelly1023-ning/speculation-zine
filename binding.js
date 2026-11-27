import * as THREE from 'three';

// Each visible run is fed around a fixed book edge into the underside.
// There is no fragment translation, breakup, scattering or opacity fade.
export function createBinding(scene){
 const group=new THREE.Group();group.name='edge-fed-cover-yarn';scene.add(group);
 const K=new THREE.Vector3(.252,-.168,.098),N=84,R=7,mains=[],details=[];
 const dark=new THREE.Color('#7c202c'),light=new THREE.Color('#bd5558');
 const material=new THREE.MeshStandardMaterial({vertexColors:true,roughness:.94,metalness:0});
 let started=null,phase='bound',elapsed=0,relay=null;
 const smooth=(t,a,b)=>THREE.MathUtils.smoothstep(t,a,b);
 const edges=[
  {point:new THREE.Vector3(-.62,.327,.095),out:new THREE.Vector3(-1,0,0)},
  {point:new THREE.Vector3(-.62,-.214,.095),out:new THREE.Vector3(-1,0,0)},
  {point:new THREE.Vector3(.252,.691,.095),out:new THREE.Vector3(0,1,0)},
  {point:new THREE.Vector3(.252,-.691,.095),out:new THREE.Vector3(0,-1,0)},
  {point:new THREE.Vector3(.378,-.143,.095),out:new THREE.Vector3(1,0,0)},
 ];
 function makePath(edge,front){
  const E=edge.point,O=edge.out,B=E.clone().addScaledVector(O,-.036);B.z=.025;
  const c1=E.clone().addScaledVector(O,.034);c1.z=.025;
  const c2=E.clone().addScaledVector(O,.025);c2.z=.095;
  const path=new THREE.CurvePath();path.add(new THREE.CubicBezierCurve3(B,c1,c2,E.clone()));
  for(let i=1;i<front.length;i++)if(front[i-1].distanceTo(front[i])>.00001)path.add(new THREE.LineCurve3(front[i-1],front[i]));
  return path;
 }
 function add(curve,name,radius=.0037){
  const geometry=new THREE.TubeGeometry(curve,N,radius,R,false),colors=[],length=curve.getLength();
  for(let i=0;i<=N;i++)for(let j=0;j<=R;j++){const c=dark.clone().lerp(light,(.5+.5*Math.cos(j/R*Math.PI*2-i/N*length*210))*.6);colors.push(c.r,c.g,c.b);}
  geometry.setAttribute('color',new THREE.Float32BufferAttribute(colors,3));geometry.attributes.position.setUsage(THREE.DynamicDrawUsage);geometry.attributes.normal.setUsage(THREE.DynamicDrawUsage);
  const mesh=new THREE.Mesh(geometry,material);mesh.name=name;mesh.castShadow=false;mesh.receiveShadow=false;mesh.frustumCulled=false;group.add(mesh);
  const initial=Array.from({length:N+1},(_,i)=>curve.getPoint(i/N));
  return {mesh,radius,initial,current:initial.map(p=>p.clone()),remaining:1};
 }
 for(let i=0;i<edges.length;i++){
  const edge=edges[i],path=makePath(edge,[edge.point,K]),piece=add(path,`edge-connected-binding-${i}`);
  Object.assign(piece,{edge,path,root:path.getPoint(0),duration:.61+(i%3)*.035,index:i});mains.push(piece);
 }
 const tailPoints=[
  [K.clone(),new THREE.Vector3(.33,-.205,.09),new THREE.Vector3(.41,-.213,.065),new THREE.Vector3(.49,-.169,.027),new THREE.Vector3(.56,-.206,.009),new THREE.Vector3(.63,-.221,.007)],
  [K.clone(),new THREE.Vector3(.32,-.217,.09),new THREE.Vector3(.39,-.248,.06),new THREE.Vector3(.47,-.211,.021),new THREE.Vector3(.53,-.258,.007)],
 ];
 for(let i=0;i<2;i++)details.push(add(new THREE.CatmullRomCurve3(tailPoints[i]),`connected-knot-tail-${i}`,.003));
 for(let j=0;j<4;j++){
  const loop=[];for(let i=0;i<=32;i++){const a=i/32*Math.PI*2,rx=.016+j*.0013,ry=.010+j*.0014,angle=j*.68,x=Math.sin(a)*rx,y=Math.sin(a*2)*ry;loop.push(new THREE.Vector3(K.x+x*Math.cos(angle)-y*Math.sin(angle),K.y+x*Math.sin(angle)+y*Math.cos(angle),K.z+.004*Math.cos(a*2+j)));}
  details.push(add(new THREE.CatmullRomCurve3(loop),`connected-knot-loop-${j}`,.0031));
 }
 const tangent=new THREE.Vector3(),normal=new THREE.Vector3(),binormal=new THREE.Vector3();
 function write(piece){
  const p=piece.mesh.geometry.attributes.position,n=piece.mesh.geometry.attributes.normal;
  for(let i=0;i<=N;i++){
   const c=piece.current[i];tangent.subVectors(piece.current[Math.min(i+1,N)],piece.current[Math.max(i-1,0)]);if(tangent.lengthSq()<1e-12)tangent.set(0,1,0);tangent.normalize();normal.set(-tangent.y,tangent.x,0);if(normal.lengthSq()<1e-10)normal.set(1,0,0);normal.normalize();binormal.crossVectors(tangent,normal).normalize();
   for(let j=0;j<=R;j++){const a=j/R*Math.PI*2,ca=Math.cos(a),sa=Math.sin(a),nx=normal.x*ca+binormal.x*sa,ny=normal.y*ca+binormal.y*sa,nz=normal.z*ca+binormal.z*sa,k=i*(R+1)+j;p.setXYZ(k,c.x+piece.radius*nx,c.y+piece.radius*ny,c.z+piece.radius*nz);n.setXYZ(k,nx,ny,nz);}
  }
  p.needsUpdate=true;n.needsUpdate=true;
 }
 function nearest(p){let best=null;for(let i=0;i<edges.length;i++){const a=edges[i].point,b=K,dx=b.x-a.x,dy=b.y-a.y,u=THREE.MathUtils.clamp(((p.x-a.x)*dx+(p.y-a.y)*dy)/(dx*dx+dy*dy),0,1),q=a.clone().lerp(b,u),distance=Math.hypot(p.x-q.x,p.y-q.y);if(!best||distance<best.distance)best={index:i,point:q,distance};}return best;}
 function hit(p){return started===null&&nearest(p).distance<.026;}
 function cut(now,p=K){
  if(started!==null)return false;
  const selected=nearest(p),index=selected.index,C=selected.point;
  // The two sides of the chosen cut each keep their book-edge connection.
  // The knot-side continuation joins the right-edge run, never a loose chunk.
  for(let i=0;i<mains.length;i++)mains[i].path=makePath(edges[i],[edges[i].point,K]);
  mains[index].path=makePath(edges[index],[edges[index].point,C]);
  const relayIndex=index===4?0:4;
  mains[relayIndex].path=makePath(edges[relayIndex],[edges[relayIndex].point,K,C]);
  relay=mains[relayIndex];
  // Material coordinate of the knot on its connected continuation.
  const throughK=makePath(edges[relayIndex],[edges[relayIndex].point,K]).getLength();
  relay.knotU=throughK/relay.path.getLength();
  started=now;phase='recoil';return true;
 }
 function update(now){
  if(started===null||phase==='aftermath')return;
  elapsed=Math.max(0,(now-started)/1000);
  for(const piece of mains){
   const progress=smooth(elapsed,0,piece.duration),remaining=Math.pow(1-progress,1.25);piece.remaining=remaining;
   const wave=.022*(1-Math.exp(-40*elapsed))*Math.exp(-9*elapsed);
   for(let i=0;i<=N;i++){
    const s=i/N,u=s*remaining,p=piece.current[i];p.copy(piece.path.getPoint(u));
    // The edge/root is immovable. Only the exposed length carries a small ripple.
    const front=smooth(p.z,.075,.094),w=wave*front*Math.sin(Math.PI*s)*Math.sin(7*Math.PI*s-32*elapsed);
    p.x+=piece.edge.out.y*w;p.y-=piece.edge.out.x*w;
   }
   piece.mesh.visible=remaining>.0001;write(piece);
  }
  // Knot and tails are drawn into the same right-edge path as one connected unit.
  const removed=1-relay.remaining,knotU=Math.max(0,relay.knotU-removed),node=relay.path.getPoint(knotU);
  const tailScale=Math.pow(1-smooth(elapsed,.02,.53),1.35);
  for(const piece of details){
   for(let i=0;i<=N;i++){const original=piece.initial[i],p=piece.current[i];p.copy(node);p.x+=(original.x-K.x)*tailScale;p.y+=(original.y-K.y)*tailScale;p.z+=(original.z-K.z)*tailScale;}
   piece.mesh.visible=tailScale>.0001;write(piece);
  }
  phase=elapsed<.24?'recoil':elapsed<1.35?'under-cover':'aftermath';
  group.visible=mains.some(p=>p.mesh.visible)||details.some(p=>p.mesh.visible);
 }
 function reset(){started=null;elapsed=0;phase='bound';group.visible=true;for(const piece of [...mains,...details]){piece.mesh.visible=true;piece.remaining=1;piece.current.forEach((p,i)=>p.copy(piece.initial[i]));write(piece);}}
 function stats(){
  let maxBend=0,rootDrift=0;
  for(const piece of mains){const a=piece.current[0],b=piece.current[N],dx=b.x-a.x,dy=b.y-a.y,len=Math.hypot(dx,dy)||1;for(const p of piece.current)maxBend=Math.max(maxBend,Math.abs((p.x-a.x)*dy-(p.y-a.y)*dx)/len);
   const position=piece.mesh.geometry.attributes.position,actualRoot=new THREE.Vector3();for(let j=0;j<R;j++)actualRoot.add(new THREE.Vector3().fromBufferAttribute(position,j));actualRoot.multiplyScalar(1/R);rootDrift=Math.max(rootDrift,actualRoot.distanceTo(piece.root));
  }
  const points=[...mains,...details].flatMap(p=>p.current);
  return {mode:'edge-retraction',phase,elapsed,visible:group.visible,strands:mains.length+details.length,edgeAnchoredRuns:mains.length,rootDrift,freeFragments:0,opacity:material.opacity,shadowCasters:[...mains,...details].filter(p=>p.mesh.castShadow).length,tailCount:2,remnantsVisible:false,remaining:mains.map(p=>p.remaining),maxBend,maxHeight:Math.max(...points.map(p=>p.z)),behindCover:points.every(p=>p.x>-.62&&p.x<.38&&p.y>-.692&&p.y<.692&&p.z<.058)};
 }
 return {hit,cut,update,reset,stats,get phase(){return phase;},get elapsed(){return elapsed;},get visible(){return group.visible;}};
}
