// Her as a flat picture in the room: transparent animation clips, always turned to the camera, feet at its origin.
import * as THREE from "cottage/vendor/three/build/three.module.js";
import { choosePose, registration } from "cottage/js/poses.js";

const ALPHA_CUT = 0.5;
const PART_ID = 252 / 255;      // above the ids the set hands out, so she never shares one with furniture
const UP = new THREE.Vector3(0, 0, 1);      // the room is built Z-up

/** What the outline pass reads for her: one flat surface, so ink is drawn round her silhouette only. */
function surfaceMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: { map: { value: null } },
    vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `
      uniform sampler2D map;
      varying vec2 vUv;
      void main() {
        if (texture2D(map, vUv).a < ${ALPHA_CUT}) discard;
        gl_FragColor = vec4(0.5, 0.5, 1.0, ${PART_ID.toFixed(4)});
      }`,
  });
}

/**
 * createSprite(art, hooks) owns her pictures and the clip that is playing.
 *   art.still      { url, feet, tall }   a still picture, shown until a clip has a frame and whenever clips cannot play
 *   art.clips      name -> url           transparent videos, all framed alike
 *   art.clipFrame  { feet, tall }        the framing of every clip
 *   art.loops      name -> [from, to]    seconds: a clip that only repeats this stretch (it has a lead-in and a tail)
 *   feet / tall    where her feet are (fraction of the picture's height, from the bottom) and how much of it she fills
 *   poses           optional full-canvas stills with pixel anchors and a URL resolver
 *   hooks.change()  a new frame is ready to draw;  hooks.fault(message)  clips or the still could not be read
 * `object` goes into the room; `play(names)` loops through those clips (null hides her); `mirror(on)` flips her
 * left to right; `face(camera)` turns her to the viewer, upright; `tint(color)` dims her picture to the light round her
 * (she is drawn unlit, so at night she would glow otherwise).
 */
export function createSprite(art, hooks) {
  const look = new THREE.MeshBasicMaterial({ alphaTest: ALPHA_CUT, alphaToCoverage: true, side: THREE.DoubleSide });
  const surface = surfaceMaterial();
  const picture = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).translate(0, 0.5, 0), look);
  // She moves independently of the fixed shadow maps. Ground her with a soft contact patch.
  const contact = new THREE.Mesh(new THREE.CircleGeometry(1, 24).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: '#503626', transparent: true, opacity: 0.19, depthWrite: false, side: THREE.DoubleSide }));
  contact.scale.set(0.3, 1, 0.12);
  contact.position.y = 0.008;
  contact.userData.surface = new THREE.ShaderMaterial({ vertexShader: 'void main(){gl_Position=vec4(2.,2.,2.,1.);}', fragmentShader: 'void main(){discard;}' });
  picture.userData.surface = surface;
  const object = new THREE.Group();
  object.name = 'her';
  object.add(contact, picture);
  object.visible = false;

  const videos = new Map();           // clip name -> { video, texture }
  let still = null;                   // { texture, aspect }
  const failed = new Set();
  let queue = [], at = 0, playing = null;
  let flipped = false, occluded = false;
  let onScreen = null;                // the clip whose frames are on the plane; null while the still stands in
  const poses = art.poses;
  const images = new Map();
  let view = null, displayed = null, offset = 0, centerX = 0;

  // A rear seat hides the far-side legs. Compose once, sharing the same silhouette with the outline pass.
  function loadPose(key) {
    if (key !== 'backSit' || !poses.backSeat) return new THREE.TextureLoader().loadAsync(poses.url(key));
    const loader = new THREE.ImageLoader();
    return Promise.all(poses.backSeat.map(part => loader.loadAsync(poses.url(part)))).then(layers => {
      const canvas = document.createElement('canvas');
      canvas.width = poses.w;
      canvas.height = poses.h;
      const ctx = canvas.getContext('2d');
      for (const layer of layers) ctx.drawImage(layer, 0, 0);
      return new THREE.CanvasTexture(canvas);
    });
  }
  // The cache is bounded by the six sheet entries. A late load only requests a redraw,
  // never replaces a more recent choice or starts a hidden video.
  function image(key) {
    if (!images.has(key)) {
      images.set(key, null);
      loadPose(key).then(texture => {
        texture.colorSpace = THREE.SRGBColorSpace;
        texture.anisotropy = 2;
        images.set(key, texture);
        hooks.change();
      }, () => {
        images.set(key, false);
        hooks.fault(`姿态图未能载入（${key}），请检查角色资源或切回原版。`);
        hooks.change();
      });
    }
    return images.get(key);
  }
  function showPose(routine, right, seen, elevation, paint) {
    if (!queue.length) return;
    const place = routine.settled;
    const choice = choosePose(place, routine.heading ?? (place === 'burner' ? poses.burnerFacing : null), right, view, routine.standing);
    view = choice.view;
    const standing = !choice.seated && poses.walker;
    const stand = standing && standing.paint(choice,routine,right,seen,elevation);
    const action = choice.seated && paint?.(choice.key);
    let key = choice.key, texture = action?.texture ?? (standing ? stand?.texture : image(key));
    if (texture === false) {
      key = choice.seated ? 'frontSit' : 'front';
      texture = image(key);
    }
    if (texture === false) { object.visible = false; return; }
    if (!texture) return;
    const flip = view === 'right' && key === choice.key;
    const id = key + (flip ? '-right' : '');
    if (displayed !== id || look.map !== texture) {
      const frame = registration(action?.sheet ?? stand?.sheet ?? poses, key, flip);
      picture.scale.set(frame.width, frame.height, 1);
      centerX = frame.x;
      offset = frame.y;
      look.map = surface.uniforms.map.value = texture;
      look.needsUpdate = true;
      displayed = id;
    }
    // A displacement along the camera ray clears the rounded lip without moving the projected anchor.
    const bias = choice.seated ? (place === 'swing' || place === 'bench' ? 0.115 : 0.18) : routine.stride ? 0.245 : standing ? 0.064 : 0;
    const drop = (poses.anchors.front.foot[1] - poses.anchors.frontSit.seat[1]) / poses.visibleHeight;
    picture.position.x = centerX + (stand?.dx ?? 0);
    picture.position.y = offset + (stand?.dy ?? 0) + bias*elevation*seen - (routine.rise || 0)*drop;
    picture.position.z = bias*seen;
    contact.scale.set(choice.seated ? (place === 'table' ? 0.155 : 0.238) : 0.179, 1, choice.seated ? 0.088 : 0.076);
    contact.position.y = 0.004 * seen;
    object.visible = true;
    hooks.pose?.(id, place, action?.kind);
    return !!action;
  }

  /** Puts one picture on the plane, scaled so she is 1 unit tall with her feet on the origin. */
  function put(texture, aspect, frame) {
    look.map = surface.uniforms.map.value = texture;
    look.needsUpdate = true;
    const height = 1 / frame.tall;
    picture.scale.set(height * aspect * (flipped ? -1 : 1), height, 1);
    picture.position.y = -frame.feet * height;
    object.visible = true;
    hooks.change();
  }
  function putStill() {
    if (onScreen) return;
    if (still && queue.length) put(still.texture, still.aspect, art.still);
    else if (object.visible) { object.visible = false; hooks.change(); }
  }

  function clip(name) {
    if (!videos.has(name)) {
      const video = Object.assign(document.createElement('video'), { src: window.cottageAsset(art.clips[name]), muted: true, playsInline: true, preload: 'auto' });
      const texture = new THREE.VideoTexture(video);
      texture.colorSpace = THREE.SRGBColorSpace;
      video.addEventListener('ended', () => { if (playing === name) next(); });
      video.addEventListener('error', () => broken(name));
      const stretch = art.loops?.[name];
      const frame = () => {
        if (failed.has(name)) return;
        // also catches the start: a seek asked for before the clip has loaded is dropped
        if (stretch && !video.seeking && (video.currentTime >= stretch[1] || video.currentTime < stretch[0])) video.currentTime = stretch[0];
        // The first frame of a newly started clip puts it on the plane. Waiting for `loadeddata` instead misses a
        // clip that had already loaded: rewinding it drops its ready state and that event never comes again.
        if (playing === name && onScreen !== name) { onScreen = name; put(texture, video.videoWidth / video.videoHeight, art.clipFrame); }
        else if (playing === name) hooks.change();
        video.requestVideoFrameCallback(frame);
      };
      video.requestVideoFrameCallback(frame);
      videos.set(name, { video, texture });
    }
    return videos.get(name);
  }
  function broken(name) {
    if (failed.has(name)) return;
    failed.add(name);
    const { video, texture } = videos.get(name);
    video.pause();
    texture.dispose();
    hooks.fault(`有一段动作无法播放（${name}），已跳过。`);
    // A preloaded clip can fail while a different clip is playing.
    const wasShown = onScreen === name;
    if (wasShown) onScreen = null;
    if (playing === name) { playing = null; start(); }
    else if (wasShown) putStill();
  }
  function start() {
    // Check at most one cycle, including when every entry has failed.
    for (let i = 0; i < queue.length && failed.has(queue[at]); i++) at = (at + 1) % queue.length;
    let name = queue[at] ?? null;
    if (failed.has(name)) name = name === 'run' && !failed.has('step') ? 'step' : null;
    if (playing && playing !== name) videos.get(playing).video.pause();
    playing = name;
    if (!name) { onScreen = null; putStill(); return; }
    const { video } = clip(name);
    video.loop = queue.length === 1;
    video.currentTime = art.loops?.[name]?.[0] ?? 0;
    putStill();                         // until this clip has a frame, the clip before stays up, or the still
    // Switching clips pauses the one before; its pending play() then rejects with AbortError, which is not a failure.
    if (!document.hidden && !occluded) resume(video, name);
  }
  function next() { at = (at + 1) % queue.length; start(); }

  function resume(video, name) {
    video.play().catch(error => { if (playing === name && error?.name !== 'AbortError') broken(name); });
  }
  function syncPlayback() {
    if (!playing) return;
    const { video } = videos.get(playing);
    if (document.hidden || occluded) video.pause(); else resume(video, playing);
  }
  if (!poses) {
    document.addEventListener('visibilitychange', syncPlayback);
    // Warm the two transitions only. Request a pastime when she actually starts it.
    for (const name of ['step', 'run']) clip(name);
    new THREE.TextureLoader().loadAsync(window.cottageAsset(art.still.url)).then((texture) => {
      texture.colorSpace = THREE.SRGBColorSpace;
      still = { texture, aspect: texture.image.width / texture.image.height };
      putStill();
    }, () => hooks.fault('她的立绘没读到。'));
  }

  return {
    object,
    showPicture(visible) { picture.visible = visible && !occluded; },
    // The routine still tracks the path. Resume the current activity as she crosses the threshold.
    occlude(hidden) {
      if (hidden === occluded) return;
      occluded = hidden;
      picture.visible = contact.visible = !hidden;
      syncPlayback();
    },
    play(names) {
      const same = names && names.length === queue.length && names.every((name, i) => name === queue[i]);
      if (same) return;
      queue = names ?? []; at = 0;
      if (poses) {
        if (!queue.length) object.visible = false;
        hooks.change();
        return;
      }
      start();
    },
    mirror(on) {
      if (poses || on === flipped) return;
      flipped = on;
      picture.scale.x = Math.abs(picture.scale.x) * (flipped ? -1 : 1);
      hooks.change();
    },
    /**
     * Turns her to the viewer while she stays upright, like a card standing on the floor: a picture leaning back
     * toward the camera would put her head deep inside whatever stands behind her. Standing upright she is seen
     * from above and so drawn shorter; stretching her by the same amount gives exactly the picture facing the
     * camera would. The room is turned upright by its parent, so the camera's axes are taken in the parent's frame.
     */
    face(camera, routine, paint) {
      const toRoom = object.parent.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(camera.quaternion);
      const right = new THREE.Vector3(1, 0, 0).applyQuaternion(toRoom), away = new THREE.Vector3(0, 0, 1).applyQuaternion(toRoom);
      const seen = Math.hypot(away.x, away.y);                  // how much of an upright unit the camera sees
      if (seen < 0.05) return;                                   // straight overhead: nothing upright can face it
      right.z = 0; right.normalize();
      object.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(right, UP, new THREE.Vector3().crossVectors(right, UP)));
      object.scale.y = 1 / seen;
      if (poses) return showPose(routine, right, seen, away.z, paint);
    },
    tint(color) { look.color.set(color); hooks.change(); },
  };
}

export {surfaceMaterial,ALPHA_CUT};
