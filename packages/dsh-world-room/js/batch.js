import * as T from 'cottage/vendor/three/build/three.module.js';
import rig from 'rig';

const unit=rig.visibleHeight, W=832,H=704;
const {sin,cos}=Math, mix=(a,b,k)=>a+(b-a)*k;
const clamp=(x,r)=>Math.max(-r,Math.min(r,x));
// A single batch in painter's order. No canvas readback or texture uploads while playing.
async function compositor(renderer){
  const atlas=await new T.TextureLoader().loadAsync(window.cottageAsset('actor.png'));
  atlas.colorSpace=T.SRGBColorSpace;
  // Use the first two atlas levels for small views. The four-pixel gutters
  // leave room for linear filtering. The atlas is uploaded only once.
  atlas.minFilter=T.LinearMipmapLinearFilter;
  const target=new T.WebGLRenderTarget(W,H,{depthBuffer:false,generateMipmaps:true,minFilter:T.LinearMipmapLinearFilter});
  const scene=new T.Scene(), camera=new T.OrthographicCamera((rig.w-W)/2,(rig.w+W)/2,(H-rig.h)/2,-(H+rig.h)/2,.1,10);
  camera.position.z=1;
  const max=56,geo=new T.BufferGeometry(), indices=[];
  const attr=n=>new T.BufferAttribute(new Float32Array(max*4*n),n).setUsage(T.DynamicDrawUsage);
  const pos=attr(3),uv=attr(2);
  for(let i=0;i<max*4;i+=4)indices.push(i,i+2,i+1,i,i+3,i+2);
  geo.setAttribute('position',pos);geo.setAttribute('uv',uv);geo.setIndex(indices);
  const mesh=new T.Mesh(geo,new T.MeshBasicMaterial({
    side:T.DoubleSide,forceSinglePass:true,transparent:true,map:atlas,depthTest:false,depthWrite:false
  }));
  mesh.frustumCulled=false;
  scene.add(mesh);
  let count=0;
  function emit(id,move,crop){
    if(count>=max)throw Error("图层数超限");const [ox,oy,ow,oh,ax,ay]=rig.rects[id];
    const [x,y,w,h]=crop??[ox,oy,ow,oh],u=ax+x-ox,v=ay+y-oy;
    for(let j=0;j<4;j++){
      const a=(j===1||j===2)?w:0,b=j>1?h:0,i=count*4+j;
      const [px,py]=move(x+a,y+b);
      pos.setXYZ(i,px,-py,0);
      uv.setXY(i,(u+a)/atlas.image.width,1-(v+b)/atlas.image.height);
    }
    count++;
  }
  const clear=new T.Color();
  function flush(){
    geo.setDrawRange(0,count*6);count=0;
    pos.needsUpdate=uv.needsUpdate=true;
    const prev=renderer.getRenderTarget(),alpha=renderer.getClearAlpha();
    renderer.getClearColor(clear);
    renderer.setRenderTarget(target);renderer.setClearColor(0,0);
    renderer.render(scene,camera);
    renderer.setRenderTarget(prev);renderer.setClearColor(clear,alpha);
  }
  return {emit,flush,target,atlas,rig};
}

// Local rigid joints. A child inherits the roll of the torso.
const identity=(x,y)=>[x,y];
function joint(x,y,a,dx=0,dy=0,parent=identity){
  const c=cos(a),s=sin(a);
  return (u,v)=>parent(x+dx+c*(u-x)-s*(v-y),y+dy+s*(u-x)+c*(v-y));
}


export {compositor,joint,identity,W,H,unit};