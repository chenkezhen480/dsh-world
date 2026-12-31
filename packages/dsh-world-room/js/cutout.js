import * as T from "cottage/vendor/three/build/three.module.js";
const {sin,cos}=Math;
// A single batch in painter's order. No canvas readback or texture uploads while playing.
async function compositor(renderer, rig, url, W, H, max=24){
  const atlas=await new T.TextureLoader().loadAsync(url);
  atlas.colorSpace=T.SRGBColorSpace;
  // Use the first two atlas levels for small views. The four-pixel gutters
  // leave room for linear filtering. The atlas is uploaded only once.
  atlas.minFilter=T.LinearMipmapLinearFilter;
  const target=new T.WebGLRenderTarget(W,H,{depthBuffer:false,generateMipmaps:true,minFilter:T.LinearMipmapLinearFilter});
  const scene=new T.Scene(), camera=new T.OrthographicCamera((rig.w-W)/2,(rig.w+W)/2,(H-rig.h)/2,-(H+rig.h)/2,.1,10);
  camera.position.z=1;
  const geo=new T.BufferGeometry(), indices=[];
  const attr=n=>new T.BufferAttribute(new Float32Array(max*4*n),n).setUsage(T.DynamicDrawUsage);
  const pos=attr(3),uv=attr(2);
  for(let i=0;i<max*4;i+=4)indices.push(i,i+2,i+1,i,i+3,i+2);
  geo.setAttribute('position',pos);geo.setAttribute('uv',uv);geo.setIndex(indices);
  const mesh=new T.Mesh(geo,new T.MeshBasicMaterial({
    transparent:true,map:atlas,depthTest:false,depthWrite:false
  }));
  mesh.frustumCulled=false;
  scene.add(mesh);
  let count=0, source=0, first=0, materials;
  // Keep painter order across borrowed props without copying either atlas.
  function group(next){
    if(count>first)geo.addGroup(first*6,(count-first)*6,source);
    first=count;
    source=next;
  }
  function emit(id,move,crop,extra){
    const index=extra?1:0;
    if(index!==source){
      if(!materials){
        const props=mesh.material.clone();
        props.map=extra.atlas;
        mesh.material=materials=[mesh.material,props];
      }
      if(extra)materials[1].map=extra.atlas;
      group(index);
    }
    if (count >= max) throw Error("Too many cutout layers");
    const image=extra?extra.atlas.image:atlas.image;
    const [ox,oy,ow,oh,ax,ay]=(extra?.rig??rig).rects[id];
    const [x,y,w,h]=crop??[ox,oy,ow,oh],u=ax+x-ox,v=ay+y-oy;
    for(let j=0;j<4;j++){
      const a=(j===1||j===2)?w:0,b=j>1?h:0,i=count*4+j;
      const [px,py]=move(x+a,y+b);
      pos.setXYZ(i,px,-py,0);
      uv.setXY(i,(u+a)/image.width,1-(v+b)/image.height);
    }
    count++;
  }
  const clear=new T.Color();
  function flush(){
    if(materials)group(0);
    geo.setDrawRange(0,count*6);count=0;
    pos.needsUpdate=uv.needsUpdate=true;
    const prev=renderer.getRenderTarget(),alpha=renderer.getClearAlpha();
    renderer.getClearColor(clear);
    renderer.setRenderTarget(target);renderer.setClearColor(0,0);
    try { renderer.render(scene,camera); }
    finally {
      if(materials){geo.clearGroups();first=0;}
      renderer.setRenderTarget(prev);renderer.setClearColor(clear,alpha);
    }
  }
  return {emit,flush,target,atlas,rig};
}

// Local rigid joints. A child inherits the roll of the torso.
const identity=(x,y)=>[x,y];
function joint(x,y,a,dx=0,dy=0,parent=identity){
  const c=cos(a),s=sin(a);
  return (u,v)=>parent(x+dx+c*(u-x)-s*(v-y),y+dy+s*(u-x)+c*(v-y));
}

export {compositor,identity,joint};
