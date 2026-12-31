// The near arm passes in front of the real fruit, the far arm behind it.
// Batch the same three sleeve strips and palm as a single, camera-parallel mesh.
import * as T from "cottage/vendor/three/build/three.module.js";
import {surfaceMaterial,ALPHA_CUT} from "cottage/js/sprite.js";
export function nearArm(sprite,atlas,rig){
  const geo=new T.BufferGeometry();
  const pos=new T.BufferAttribute(new Float32Array(16*3),3).setUsage(T.DynamicDrawUsage);
  const uv=new T.BufferAttribute(new Float32Array(16*2),2).setUsage(T.DynamicDrawUsage);
  geo.setAttribute('position',pos);
  geo.setAttribute('uv',uv);
  geo.setIndex([0,4,8,12].flatMap(k=>[k,k+2,k+1,k,k+3,k+2]));
  const mesh=new T.Mesh(geo,new T.MeshBasicMaterial({map:atlas,alphaTest:ALPHA_CUT,alphaToCoverage:true}));
  mesh.userData.surface=surfaceMaterial();
  mesh.userData.surface.uniforms.map.value=atlas;
  mesh.frustumCulled=false;
  sprite.add(mesh);
  let n;
  function frame(on,b){
    mesh.visible=on;
    if(!on)return;
    n=0;
    const depth=.62*Math.cos(b);
    mesh.position.set(0,depth*Math.sin(b),depth);
    mesh.material.color.copy(sprite.material.color);
    pos.needsUpdate=uv.needsUpdate=true;
  }
  function emit(id,move,crop){
    const [ox,oy,ow,oh,u,v]=rig.rects[id];
    const [x,y,w,h]=crop??[ox,oy,ow,oh];
    for(const [s,t] of [[x,y],[x+w,y],[x+w,y+h],[x,y+h]]){
      const [a,b]=move(s,t);
      uv.setXY(n,(u+s-ox)/atlas.image.width,1-(v+t-oy)/atlas.image.height);
      pos.setXYZ(n++,(a-rig.w*.5)/rig.visibleHeight,(rig.h*.5-b)/rig.visibleHeight,0);
    }
  }
  return {frame,emit};
}
