// PC版の MuJoCo シーン（site.scene.gz）を WebGL で描く。物体の置き方は towersim/site/scene.py の Poser と同じ。
import * as T from 'three';

// PC版の固定機能シェーダと同じく、sRGB値のまま照明を計算する（リニア変換をしない）。
T.ColorManagement.enabled = false;

const asset = new URL('./site.scene.gz', import.meta.url);
const Z = new T.Vector3(0, 0, 1);
const rad = T.MathUtils.degToRad;
const fromY = new T.Quaternion().setFromAxisAngle(new T.Vector3(1, 0, 0), Math.PI / 2); // three の円柱は y 軸向き
export const yawQuat = a => new T.Quaternion().setFromAxisAngle(Z, a);

const HIDDEN = new T.Vector3(0, 0, -30);
const CRANE = new T.Vector3(7, -7, 1.55);
const DECK_Z = .78;
const HORIZON = 0xd2deec;
// 材質ごとのテクスチャ1枚の大きさ(m)。PC版は砂利が20cm周期で、遠目にはただの灰色に見える。
const TILE = {gravel: 2.6, concrete: 1.1, safety_yellow: 1.4, frame_paint: 1.4, tower_steel: .7, steel: .7, steel_b: .7};

const bytes = s => Uint8Array.fromBase64 ? Uint8Array.fromBase64(s) : Uint8Array.from(atob(s), c => c.charCodeAt(0));

/** 配信サーバーによっては .gz に Content-Encoding を付け、ブラウザが先に展開する。中身を見て判断する。 */
export async function loadScene(url = asset) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`site.scene.gz: HTTP ${response.status}`);
  const body = new Uint8Array(await response.arrayBuffer());
  const packed = body[0] === 0x1f && body[1] === 0x8b;
  const stream = new Blob([body]).stream();
  return new Response(packed ? stream.pipeThrough(new DecompressionStream('gzip')) : stream).json();
}

// ---------------------------------------------------------------- 形
/** 地面の高さ(m)。カメラが丘にもぐったり、地形の外へ出たりしないように使う。 */
function groundHeight([rows, cols, [w, h, z], height]) {
  const samples = new Float32Array(bytes(height).buffer);
  return (x, y) => {
    const c = T.MathUtils.clamp(Math.round((x + w) / (2 * w) * (cols - 1)), 0, cols - 1);
    const r = T.MathUtils.clamp(Math.round((y + h) / (2 * h) * (rows - 1)), 0, rows - 1);
    return samples[r * cols + c] * z;
  };
}
function terrainGeometry([rows, cols, [w, h, z], height]) {
  const samples = new Float32Array(bytes(height).buffer);
  const g = new T.PlaneGeometry(w * 2, h * 2, cols - 1, rows - 1), p = g.attributes.position;
  for (let i = 0; i < p.count; i++) p.setZ(i, samples[(rows - 1 - Math.floor(i / cols)) * cols + i % cols] * z);
  g.computeVertexNormals();
  return g;
}
function meshGeometry([points, faces]) {
  const g = new T.BufferGeometry(), xyz = new Float32Array(bytes(points).buffer);
  g.setAttribute('position', new T.BufferAttribute(xyz, 3));
  g.setIndex(new T.BufferAttribute(new Uint32Array(bytes(faces).buffer), 1));
  const uv = new Float32Array(xyz.length / 3 * 2);
  for (let i = 0; i < uv.length / 2; i++) { uv[2 * i] = xyz[3 * i] + xyz[3 * i + 1]; uv[2 * i + 1] = xyz[3 * i + 2]; }
  g.setAttribute('uv', new T.BufferAttribute(uv, 2));
  g.computeVertexNormals();
  return g;
}
/** 1辺の長さに関係なく、テクスチャの粒の大きさがそろう箱。 */
function boxGeometry(a, b, c, tile) {
  const g = new T.BoxGeometry(2 * a, 2 * b, 2 * c), uv = g.attributes.uv;
  const size = [[c, b], [a, c], [a, b]];
  for (let i = 0; i < uv.count; i++) {
    const [u, v] = size[Math.floor(i / 8)];
    uv.setXY(i, uv.getX(i) * 2 * u / tile, uv.getY(i) * 2 * v / tile);
  }
  return g;
}

// ---------------------------------------------------------------- 材質
function groundDetail(material, detail) {
  // 1画素17cmの地面テクスチャに細かい粒を重ね、寄ったときのぼやけを抑える。
  material.onBeforeCompile = shader => {
    shader.uniforms.detailMap = {value: detail};
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform sampler2D detailMap;')
      .replace('#include <map_fragment>', `#include <map_fragment>
        float grain = texture2D(detailMap, vMapUv * 61.0).g * .6 + texture2D(detailMap, vMapUv * 17.0).g * .4;
        diffuseColor.rgb *= mix(1.0, .55 + .85 * grain, exp(-length(vViewPosition) * .022));`);
  };
}
function clearNearCamera(material) {
  // カメラのすぐ前の木は、点描状に間引いて現場を隠さないようにする。
  material.onBeforeCompile = shader => {
    shader.fragmentShader = shader.fragmentShader.replace('#include <map_fragment>', `#include <map_fragment>
      float grid = fract(52.9829189 * fract(dot(floor(gl_FragCoord.xy), vec2(.06711056, .00583715))));
      if (smoothstep(11.0, 24.0, length(vViewPosition)) <= grid * .98 + .01) discard;`);
  };
}

export async function loadSiteView(canvas) {
  const data = await loadScene();
  const small = matchMedia('(pointer: coarse)').matches;
  const renderer = new T.WebGLRenderer({canvas, antialias: true, powerPreference: 'high-performance'});
  renderer.outputColorSpace = T.LinearSRGBColorSpace;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = T.PCFShadowMap;
  let pixelRatio = Math.min(devicePixelRatio, 2);

  const scene = new T.Scene();
  scene.fog = new T.Fog(HORIZON, 70, 430);
  const camera = new T.PerspectiveCamera(45, 16 / 9, .3, 700);
  camera.up.copy(Z);

  const textures = Object.fromEntries(await Promise.all(Object.entries(data.textures).map(async ([id, png]) => {
    const t = await new T.TextureLoader().loadAsync('data:image/png;base64,' + png);
    t.wrapS = t.wrapT = T.RepeatWrapping;
    t.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy());
    return [id, t];
  })));
  const materials = new Map();
  function material(spec, tree) {
    const key = `${spec}/${tree}`;
    if (materials.has(key)) return materials.get(key);
    const [rgba, tex, specular, shininess] = typeof spec === 'string' ? data.materials[spec] : [spec, -1, .5, .5];
    const power = Math.max(1, shininess * 128);
    const m = new T.MeshPhongMaterial({
      color: new T.Color(...rgba), map: textures[tex] ?? null, shininess: power,
      // three の Blinn-Phong は (n/2+1)/4 倍されるので、その分を割り戻す
      specular: new T.Color().setScalar(Math.min(1, specular * .375 * 4 / (power / 2 + 1))),
      flatShading: tree
    });
    if (spec === 'ground') groundDetail(m, textures[data.materials.gravel[1]]);
    if (tree) clearNearCamera(m);
    materials.set(key, m);
    return m;
  }

  // ---- 物体
  const meshes = data.meshes.map(meshGeometry), terrain = terrainGeometry(data.terrain);
  function geometry(kind, id, [a, b, c], mat) {
    const tile = TILE[mat] ?? 1;
    switch (kind) {
      case 'box': return boxGeometry(a, b, c, tile);
      case 'cylinder': return new T.CylinderGeometry(a, a, b * 2, 28).applyQuaternion(fromY);
      case 'capsule': return new T.CapsuleGeometry(a, b * 2, 4, 12).applyQuaternion(fromY);
      case 'mesh': return meshes[id];
      case 'hfield': return terrain;
      default: throw new Error('Unsupported geometry: ' + kind);
    }
  }
  const groups = [], bodies = new Map();
  for (const [name, parent, p, q, nodes] of data.bodies) {
    const g = new T.Group();
    g.position.set(...p); g.quaternion.set(...q);
    (groups[parent] ?? scene).add(g);
    groups.push(g); bodies.set(name, g);
    for (const [kind, id, size, pos, quat, mat] of nodes) {
      const node = new T.Mesh(geometry(kind, id, size, mat), material(mat, name === 'forest'));
      node.position.set(...pos); node.quaternion.set(...quat);
      node.castShadow = kind !== 'hfield' && !(kind === 'box' && Math.min(...size) < .011);
      node.receiveShadow = true;
      node.userData = {body: name, kind, material: mat};
      g.add(node);
    }
  }

  // ---- 空と光。強さは PC版の <visual>/<light> の値（three は拡散反射を π で割るので π 倍する）
  const sky = new T.Mesh(new T.SphereGeometry(600, 24, 16), new T.ShaderMaterial({
    side: T.BackSide, depthWrite: false, fog: false,
    uniforms: {top: {value: new T.Color(.36, .55, .82)}, low: {value: new T.Color(HORIZON)}},
    vertexShader: 'varying vec3 dir; void main(){ dir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }',
    fragmentShader: 'uniform vec3 top, low; varying vec3 dir; void main(){ gl_FragColor = vec4(mix(low, top, pow(clamp(normalize(dir).z * 1.6, 0., 1.), .7)), 1.); }'
  }));
  sky.renderOrder = -1;
  const headlight = new T.PointLight(new T.Color(.4, .4, .4), Math.PI, 0, 0);
  const sun = new T.DirectionalLight(new T.Color(.8, .78, .72), Math.PI);
  sun.target.position.set(4, 3, 0);
  sun.position.copy(sun.target.position).addScaledVector(new T.Vector3(-.45, .35, -1).normalize(), -130);
  sun.castShadow = true;
  sun.shadow.mapSize.setScalar(small ? 2048 : 4096);
  Object.assign(sun.shadow.camera, {left: -46, right: 46, top: 46, bottom: -46, near: 20, far: 220});
  sun.shadow.normalBias = .05;
  sun.shadow.bias = -.0004;
  sun.shadow.autoUpdate = false;
  scene.add(sky, headlight, sun, sun.target, new T.AmbientLight(new T.Color(.42, .43, .45), Math.PI));

  // ---- ワイヤーと目印（毎フレーム置き直す）
  const rod = new T.CylinderGeometry(1, 1, 1, 8).applyQuaternion(fromY);
  const wires = [], dir = new T.Vector3();
  let used = 0;
  const wireMaterial = Object.fromEntries(Object.entries({rope: [.1, .1, .1], sling: [.15, .15, .15], guy: [.95, .85, .2]})
    .map(([k, c]) => [k, new T.MeshPhongMaterial({color: new T.Color(...c)})]));
  const marker = new T.Mesh(new T.SphereGeometry(.28, 20, 14),
    new T.MeshBasicMaterial({color: new T.Color(1, .85, .2), transparent: true, opacity: .55, depthTest: false}));
  marker.visible = false;
  scene.add(marker);

  const body = name => bodies.get(name);
  const tipLocal = new T.Vector3(...data.tip);
  const toPose = ([p, q]) => [new T.Vector3(...p), new T.Quaternion(...q)];
  const look = new T.Vector3(11, 3, 5), cam = {dist: 46, az: 200, el: -16};
  const heightAt = groundHeight(data.terrain), edge = data.terrain[2][0] - 8;
  let width = 0, height = 0, frames = 0, slow = 0, shadowEvery = 1;

  return {
    scene,
    tower: new T.Vector3(...data.tower),
    crane0: CRANE,
    stub: k => toPose(data.stubs[k]),
    midpanel: k => toPose(data.midpanel[k]),
    horizontals: data.horizontals,
    stock: id => toPose(data.slots[id][0]),
    yard: id => toPose(data.slots[id][1]),
    final: id => toPose(data.slots[id][2]),
    pos: name => body(name).position.clone(),
    quat: name => body(name).quaternion.clone(),
    put(name, p, q) { body(name).position.copy(p); if (q) body(name).quaternion.copy(q); },
    hide(name) { body(name).position.copy(HIDDEN); },
    onAgv([x, y, yaw], i) {
      const off = -.6 + .3 * (i % 5);
      return [new T.Vector3(x - Math.sin(yaw) * off - Math.cos(yaw) * .3, y + Math.cos(yaw) * off - Math.sin(yaw) * .3,
        DECK_Z + .13 * Math.floor(i / 5)), yawQuat(yaw)];
    },
    /** フックの方向へ旋回する。 */
    craneTo(p) { body('crane_upper').quaternion.copy(yawQuat(Math.atan2(p.y - CRANE.y, p.x - CRANE.x))); },
    tip: () => tipLocal.clone().applyQuaternion(body('crane_upper').quaternion).add(body('crane_upper').position),

    wire(a, b, r, kind) {
      if (used === wires.length) { wires.push(new T.Mesh(rod)); scene.add(wires[used]); wires[used].castShadow = true; }
      const w = wires[used++];
      dir.subVectors(b, a);
      w.visible = true;
      w.material = wireMaterial[kind];
      w.position.addVectors(a, b).multiplyScalar(.5);
      w.scale.set(r, r, dir.length());
      w.quaternion.setFromUnitVectors(Z, dir.normalize());
    },
    mark(p) { marker.visible = !!p; if (p) marker.position.copy(p); },

    /** shot = [注視点, 距離, 方位, 仰角] へなめらかに寄せる。user は見回し操作の分。 */
    follow([target, dist, az, el], user, dt) {
      const k = 1 - Math.exp(-dt * 3);
      look.lerp(dir.set(...target), k);
      cam.dist += (dist * user.zoom - cam.dist) * k;
      cam.az += (T.MathUtils.euclideanModulo(az + user.az - cam.az + 180, 360) - 180) * k;
      cam.el += (T.MathUtils.clamp(el + user.el, -80, -3) - cam.el) * k;
    },
    /** 上下のパネルで隠れる割合を渡すと、見えている部分の中央に現場が来るようにずらす。 */
    render(dt, {top, bottom}) {
      for (let i = used; i < wires.length; i++) wires[i].visible = false;
      used = 0;
      const w = canvas.clientWidth, h = canvas.clientHeight;
      if (!w || !h) return;
      if (w !== width || h !== height) {
        [width, height] = [w, h];
        renderer.setPixelRatio(pixelRatio);
        renderer.setSize(w, h, false);
      }
      // PC版は16:9固定。それより縦長なら、画角と距離で横幅の不足を補う
      const narrow = T.MathUtils.clamp(1.6 * h * (1 - top - bottom) / w, 1, 2.2);
      camera.aspect = w / h;
      camera.fov = Math.min(72, 45 / (1 - top - bottom) * Math.sqrt(narrow));
      camera.setViewOffset(w, h, 0, h * (bottom - top) / 2, w, h);
      const a = rad(cam.az), e = rad(cam.el), fx = -Math.cos(e) * Math.cos(a), fy = -Math.cos(e) * Math.sin(a);
      const reach = (from, f) => Math.abs(f) < 1e-3 ? Infinity : (Math.sign(f) * edge - from) / f;
      const d = Math.min(cam.dist * Math.sqrt(narrow), reach(look.x, fx), reach(look.y, fy));
      camera.position.set(look.x + d * fx, look.y + d * fy, look.z - d * Math.sin(e));
      camera.position.z = Math.max(camera.position.z, heightAt(camera.position.x, camera.position.y) + 1.6);
      camera.lookAt(look);
      headlight.position.copy(camera.position);
      sky.position.copy(camera.position);
      sun.shadow.needsUpdate = frames++ % shadowEvery === 0;
      renderer.render(scene, camera);
      // 重い端末では、影の細かさと更新間隔 → 解像度の順に落として滑らかさを優先する
      slow = dt > .04 ? slow + dt : Math.max(0, slow - 2 * dt);
      if (slow > .8) {
        slow = 0;
        if (shadowEvery < 4) {
          shadowEvery = 4;
          sun.shadow.mapSize.setScalar(1536);
          sun.shadow.map?.dispose();
          sun.shadow.map = null;
          frames = 0;
        } else if (pixelRatio > .5) { pixelRatio = Math.max(.5, pixelRatio * .7); width = 0; }
      }
    }
  };
}
