import * as T from 'three';

const asset = new URL('./site.scene.gz', import.meta.url);
const vector = p => new T.Vector3(...p);
const quat = q => new T.Quaternion(...q);
const zAxis = new T.Vector3(0, 0, 1);
const fromZ = new T.Quaternion().setFromAxisAngle(new T.Vector3(1, 0, 0), Math.PI / 2);
const pixels = s => Uint8Array.fromBase64 ? Uint8Array.fromBase64(s) : Uint8Array.from(atob(s), c => c.charCodeAt(0));
const floats = s => new Float32Array(pixels(s).buffer);
const indices = s => new Uint32Array(pixels(s).buffer);
const yaw = t => new T.Quaternion().setFromAxisAngle(zAxis, t);
const rad = n => n * Math.PI / 180;

function ground([rows, cols, [w, h, z], height]) {
  const samples = floats(height);
  const result = new T.PlaneGeometry(w * 2, h * 2, cols - 1, rows - 1);
  const p = result.getAttribute('position');
  for (let i = 0; i < p.count; i++) p.setZ(i, samples[(rows - 1 - Math.floor(i / cols)) * cols + i % cols] * z);
  result.computeVertexNormals();
  return result;
}
function importedMesh([points, faces]) {
  const g = new T.BufferGeometry();
  g.setAttribute('position', new T.BufferAttribute(floats(points), 3));
  g.setIndex(new T.BufferAttribute(indices(faces), 1));
  g.computeVertexNormals();
  return g;
}
function shape(kind, id, [a, b, c], meshes, terrain) {
  switch (kind) {
    case 'box': return new T.BoxGeometry(a * 2, b * 2, c * 2);
    case 'cylinder': return new T.CylinderGeometry(a, a, b * 2, 16).applyQuaternion(fromZ);
    case 'capsule': return new T.CapsuleGeometry(a, b * 2, 3, 8).applyQuaternion(fromZ);
    case 'mesh': return meshes[id];
    case 'hfield': return terrain;
    default: throw new Error('Unsupported desktop geometry: ' + kind);
  }
}
const hang = new T.Vector3(), anchor = new T.Vector3(), desiredEye = new T.Vector3(), desiredLook = new T.Vector3();
const lineColor = 0x413c30;

export async function loadSiteView(canvas) {
  const response = await fetch(asset);
  if (!response.ok || !response.body) throw new Error('The site model could not be loaded');
  const data = await new Response(response.body.pipeThrough(new DecompressionStream('gzip'))).json();
  const renderer = new T.WebGLRenderer({canvas, antialias:true, powerPreference:'low-power'});
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
  renderer.outputColorSpace = T.SRGBColorSpace;
  const scene = new T.Scene();
  scene.background = new T.Color(0xb9d1e6);
  scene.fog = new T.FogExp2(0xb9d1e6, .008);
  const camera = new T.PerspectiveCamera(45, 1, .1, 280);
  camera.up.set(0, 0, 1);
  const look = vector(data.tower);
  const meshes = data.meshes.map(importedMesh), terrain = ground(data.terrain);
  const groups = [];
  const textureLoader = new T.TextureLoader(), textures = new Map(), materials = new Map();
  function material(rgba, tex, repeat, kind) {
    const key = [rgba, tex, repeat, kind === 'mesh'].toString();
    if (materials.has(key)) return materials.get(key);
    const [r,g,b,a] = rgba;
    let map = null;
    if (tex >= 0 && kind !== 'mesh') {
      const tKey = [tex, repeat].toString();
      if (!textures.has(tKey)) {
        const t = textureLoader.load('data:image/png;base64,' + data.textures[tex]);
        t.colorSpace = T.SRGBColorSpace;
        t.wrapS = t.wrapT = T.RepeatWrapping;
        t.repeat.set(...repeat);t.anisotropy = 4;
        textures.set(tKey, t);
      }
      map = textures.get(tKey);
    }
    const value = new T.MeshStandardMaterial({
      color: new T.Color().setRGB(r,g,b,T.SRGBColorSpace), map, opacity:a, transparent:a < .99,
      roughness: .89, side:kind==='mesh' ? T.DoubleSide : T.FrontSide
    });
    materials.set(key, value);
    return value;
  }
  const byName = new Map();
  for (const [name, parent, pos, q, nodes] of data.bodies) {
    const group = new T.Group();
    group.name = name;group.position.set(...pos);group.quaternion.set(...q);
    (groups[parent] || scene).add(group);
    groups.push(group);byName.set(name, group);
    for (const [kind, id, size, p, rotation, rgba, texture, repeat] of nodes) {
      const node = new T.Mesh(shape(kind,id,size,meshes,terrain), material(rgba,texture,repeat,kind));
      node.position.set(...p);node.quaternion.set(...rotation);
      group.add(node);
    }
  }
  const skyLight = new T.HemisphereLight(0xeaf4ff,0x53482e,2.1);skyLight.position.z=40;scene.add(skyLight);
  const sun = new T.DirectionalLight(0xfff3de,2.5);sun.position.set(38,-32,57);scene.add(sun);

  const cable = new T.Line(new T.BufferGeometry().setAttribute('position',new T.BufferAttribute(new Float32Array(6),3)),
    new T.LineBasicMaterial({color:lineColor}));
  cable.frustumCulled = false;scene.add(cable);
  const guyLines = [...Array(4)].map(()=> {
    const g = new T.Line(new T.BufferGeometry().setAttribute('position',new T.BufferAttribute(new Float32Array(6),3)),
      new T.LineBasicMaterial({color:0xd8b342}));
    g.frustumCulled=false;scene.add(g);return g;
  });
  const colorAlert = new T.MeshStandardMaterial({color:0xb65930,roughness:.75});
  const stock = data.slots, [tx,ty] = data.tower;
  const group = name => byName.get(name);
  const place = (name,[p,q]) => {const g=group(name);g.visible=true;g.position.set(...p);g.quaternion.set(...q);return g;};
  function segment(line, a, b) {
    const p=line.geometry.attributes.position;p.setXYZ(0,a.x,a.y,a.z);p.setXYZ(1,b.x,b.y,b.z);p.needsUpdate=true;
  }
  function cameraPose(s, orbit) {
    let [x,y,z,d,az,el]=[tx-5,ty+1,4,55,252,-21];
    if (s.mode==='foot') {
      const [fx,fy]=data.stubs[s.i][0];
      [x,y,z,d,az,el]=[fx,fy,.45,8.5,140+90*s.i,-33];
    } else if (['found_check','pour','cure','backfill'].includes(s.mode)) {
      [x,y,z,d,az,el]=[tx,ty,.5,23,225,-45];
    } else if (['order','haul','material'].includes(s.mode)) {
      [x,y,z,d,az,el]=[-6,7,.5,31,288,-38];
    } else if (['swing','aim','check','set'].includes(s.mode)) {
      [x,y,z,d,az,el]=[tx-1,ty,3,24,42,-21];
    } else if (['torque','marks','inspect','result'].includes(s.mode)) {
      [x,y,z,d,az,el]=[tx,ty,2.5,22,43,-25];
    }
    const horizontal = Math.cos(rad(el))*d, a = rad(az)+orbit;
    desiredLook.set(x,y,z);desiredEye.set(x+horizontal*Math.cos(a),y+horizontal*Math.sin(a),z-d*Math.sin(rad(el)));
  }
  let width=0,height=0,first=true;
  function draw(s, parts, angle, swing, aim) {
    const w=canvas.clientWidth,h=canvas.clientHeight;
    if (!w||!h) return;
    if (width!==w||height!==h) {
      width=w;height=h;camera.aspect=w/h;camera.updateProjectionMatrix();renderer.setSize(w,h,false);
    }
    cameraPose(s,angle);
    if(first){camera.position.copy(desiredEye);look.copy(desiredLook);first=false;}
    camera.position.lerp(desiredEye,.12);look.lerp(desiredLook,.12);camera.lookAt(look);
    const active = s.mode!=='title', poured=s.stage>0||['pour','cure','backfill'].includes(s.mode);
    for(let i=0;i<4;i++){
      const [p,q]=data.stubs[i], [x,y]=p;
      group('pit'+i).visible=s.stage===0&&s.mode!=='backfill';
      group('footing'+i).visible=poured;
      group('footing'+i).position.set(tx+(i===0||i===3?4:-4),ty+(i<2?4:-4),s.mode==='pour'?-.4*(1-Math.min(1,s.phase/2)):0);
      group('stub'+i).visible=active&&(s.mode!=='foot'||i<=s.i);
      group('stub'+i).position.set(x+s.foot[i][0]*.005,y+s.foot[i][1]*.005,p[2]);
      group('stub'+i).quaternion.set(...q);
    }

    const attaching=['swing','aim','check','set'].includes(s.mode);
    const current=parts[s.part], hanging=attaching&&current;
    const movingJoint = s.mode==='torque'?parts[s.i]:
      s.mode==='robot_bolt'?parts[4+Math.min(11,Math.floor(s.robotBolt/2))]:current;
    const transport = s.logistics && !s.logistics.done;
    for(let i=0;i<2;i++){
      const agv=group('agv'+i);
      agv.visible=!!transport;
      if(transport){
        const v=s.logistics.vehicles[i], p=s.logistics.pose(v), ahead=s.logistics.pose({...v,s:v.s+.1});
        let a=Math.atan2(ahead[1]-p[1],ahead[0]-p[0])+(v.state==='back'?Math.PI:0);
        if(!Number.isFinite(a))a=0;
        agv.position.set(...p,0);agv.quaternion.copy(yaw(a));
      }
    }
    for(const p of parts){
      const g=group('m_'+p.id);
      if(!active){place('m_'+p.id,stock[p.id][2]);continue;}
      const delivered=s.logistics?.arrived.includes(p.kind);
      const vehicle=transport&&s.logistics.vehicles.find(v=>v.bundle===p.kind&&['out','unload'].includes(v.state));
      let slot=stock[p.id][s.placed.has(p.id)?2:delivered?1:0];
      const groupParts=parts.filter(item=>item.kind===p.kind);
      if(vehicle){
        const i=s.logistics.vehicles.indexOf(vehicle),agv=group('agv'+i),n=groupParts.indexOf(p);
        const point=new T.Vector3(-.3,-.6+.3*(n%5),.78+.13*Math.floor(n/5)).applyQuaternion(agv.quaternion).add(agv.position);
        slot=[point.toArray(),agv.quaternion.toArray()];
      }
      place('m_'+p.id,slot);
      for(const node of g.children){
        node.userData.normal??=node.material;
        node.material=s.wrong.has(p.id)?colorAlert:node.userData.normal;
      }
      if(hanging&&current.id===p.id){
        const [end,q]=stock[p.id][2], [yard,yq]=stock[p.id][1];
        if(s.mode==='check'){
          g.position.set(yard[0],yard[1],yard[2]+.28);
          g.quaternion.set(...yq);
        }else if(s.mode==='set'&&p.kind!==0){
          const u=Math.min(1,s.phase/3),t=u*u*(3-2*u);
          g.position.set(yard[0]+t*(end[0]-yard[0]),yard[1]+t*(end[1]-yard[1]),
            yard[2]+t*(end[2]-yard[2])+5*Math.sin(Math.PI*t));
          g.quaternion.set(...yq).slerp(quat(q),t);
        }else{
          const a=s.mode==='swing'?swing()*s.amp*.065:0,b=s.mode==='aim'?aim():[0,0];
          const lift=s.mode==='set'?.35*Math.max(0,1-s.phase/.6):s.mode==='aim'?.35:1.45;
          g.position.set(end[0]+a+b[0]*.025,end[1]+b[1]*.025,end[2]+lift);
          g.quaternion.set(...q);
        }
        hang.copy(g.position);
        hang.z+=p.kind===0?2.4:.42;
        if(s.mode==='check')hang.z+=.6;
      }
    }
    const upper=group('crane_upper');
    if(s.mode==='foot'){
      const [p]=data.stubs[s.i];hang.set(p[0]+s.foot[s.i][0]*.005,p[1]+s.foot[s.i][1]*.005,.96);
    }else if(!hanging)hang.set(tx-3,ty-2,8);
    const heading=Math.atan2(hang.y-upper.position.y,hang.x-upper.position.x);
    upper.quaternion.copy(yaw(heading));
    anchor.copy(vector(data.tip)).applyQuaternion(upper.quaternion).add(upper.position);
    group('hook').visible=active;group('hook').position.copy(hang);
    cable.visible=active;segment(cable,anchor,group('hook').position);

    for(let i=0;i<2;i++){
      const robot=group('robot'+i);
      robot.visible=active&&s.stage>=2;
      const end=movingJoint?(i===0?movingJoint.a:movingJoint.b):[-10,-2,.3];
      const working=['torque','check','set','robot_bolt'].includes(s.mode);
      robot.position.set(tx+end[0]+(i===0?-.56:.56),ty+end[1]-.25,working?Math.max(.25,end[2]-.2):.27);
      robot.quaternion.copy(yaw(i===0?0:Math.PI));
    }
    for(let i=0;i<4;i++){
      const g=guyLines[i], p=parts[i], [,q]=stock[p.id][2];
      const a=vector(stock[p.id][2][0]).add(new T.Vector3(2,0,0).applyQuaternion(quat(q)));
      g.visible=s.guys.has(p.id);
      if(g.visible)segment(g,a,new T.Vector3(tx+(i===0||i===3?7:-7),ty+(i<2?7:-7),.08));
    }
    renderer.render(scene,camera);
  }
  return {draw};
}
