import * as T from "three";
import {OrbitControls} from "three/addons/controls/OrbitControls.js";
import {OBJLoader} from "three/addons/loaders/OBJLoader.js";
import {RoomEnvironment} from "three/addons/environments/RoomEnvironment.js";
import {toCreasedNormals} from "three/addons/utils/BufferGeometryUtils.js";

const ns="http://www.w3.org/2000/svg";
const V=(...a)=>new T.Vector3(...a);
function svg(tag,attrs,parent){
  const node=document.createElementNS(ns,tag);
  for(const [k,v] of Object.entries(attrs))node.setAttribute(k,v);
  parent.append(node);return node;
}
export function viewport(host,overlay,callbacks){
  const renderer=new T.WebGLRenderer({antialias:true,alpha:true});
  renderer.setPixelRatio(Math.min(devicePixelRatio,2));
  renderer.setClearColor(0,0);
  renderer.shadowMap.enabled=true;renderer.shadowMap.type=T.PCFSoftShadowMap;
  renderer.toneMapping=T.ACESFilmicToneMapping;renderer.toneMappingExposure=1.18;
  host.append(renderer.domElement);
  const scene=new T.Scene(),camera=new T.OrthographicCamera(-100,100,100,-100,.1,5000);
  camera.up.set(0,0,1);
  const pmrem=new T.PMREMGenerator(renderer), room=new RoomEnvironment();
  const env=pmrem.fromScene(room,.04);scene.environment=env.texture;room.dispose();pmrem.dispose();
  scene.environmentIntensity=.73;
  const light=new T.DirectionalLight(0xf0fff8,2.2);light.position.set(-100,-130,240);
  light.castShadow=true;light.shadow.mapSize.set(2048,2048);Object.assign(light.shadow.camera,{left:-160,right:160,top:160,bottom:-160});
  light.shadow.normalBias=.1;light.shadow.bias=-.0003;scene.add(light);
  scene.add(new T.HemisphereLight(0xe6f5ff,0x46534f,1.35));
  const floor=new T.Mesh(new T.PlaneGeometry(4500,4500),new T.ShadowMaterial({opacity:.25}));floor.position.z=-.14;floor.receiveShadow=true;scene.add(floor);
  const grid=new T.GridHelper(1800,180,0x5b676c,0x607178);grid.rotation.x=Math.PI/2;grid.position.z=-.11;
  grid.material.transparent=true;grid.material.opacity=.14;scene.add(grid);
  scene.fog=new T.FogExp2(0xf1f5f8,.0008);
  const controls=new OrbitControls(camera,renderer.domElement);
  controls.enableDamping=false;controls.minZoom=.1;controls.maxZoom=15;controls.maxPolarAngle=Math.PI*.96;
  const root=new T.Group();scene.add(root);const loader=new OBJLoader(),ray=new T.Raycaster();
  let sceneModel=null,selected=null,isolated=null,tool="select",dimensions=true,span=150;
  let center=V(0,0,30),mode="iso",strokes=[],activeStroke=null,start=null,dirty=true,jointDrag=null;
  const dirs={iso:[.85,-1.95,.84],front:[0,-1,.00001],top:[.00001,0,1],right:[1,0,.00001]};
  function schedule(){dirty=true}
  function resize(){
    const {width:w,height:h}=host.getBoundingClientRect();if(!w||!h)return;
    renderer.setSize(w,h,false);
    camera.left=-span*w/h/2;camera.right=-camera.left;camera.top=span/2;camera.bottom=-span/2;
    camera.updateProjectionMatrix();overlay.setAttribute("viewBox",`0 0 ${w} ${h}`);schedule();
  }
  new ResizeObserver(resize).observe(host);
  function orient(name="iso", reset=false){
    mode=name;
    const target=reset?center:controls.target;
    camera.position.copy(target).add(V(...dirs[name]).normalize().multiplyScalar(Math.max(260,span*2)));
    controls.target.copy(target);if(reset)camera.zoom=1;
    camera.updateProjectionMatrix();controls.update();schedule();
  }
  function fit(){
    const box=new T.Box3();root.children.filter(m=>m.visible).forEach(m=>box.expandByObject(m));
    if(box.isEmpty())return;
    box.getCenter(center);const size=box.getSize(V());
    const aspect=host.clientWidth/Math.max(1,host.clientHeight);
    span=Math.max(size.length()*.99,Math.hypot(size.x,size.y)*1.34/aspect,12);
    resize();orient(mode,true);
  }
  function clear(){
    for(const item of [...root.children]){
      item.traverse(n=>{n.geometry?.dispose();n.material?.dispose()});root.remove(item);
    }
  }
  // A newly introduced face plane identifies hole walls, shoulders and bevels,
  // without tinting an existing flat face when the kernel retriangulates it.
  function planes(geometry,visit){
    const pos=geometry.attributes.position,a=V(),b=V(),c=V();
    for(let i=0;i<pos.count;i+=3){
      a.fromBufferAttribute(pos,i);b.fromBufferAttribute(pos,i+1).sub(a);c.fromBufferAttribute(pos,i+2).sub(a);
      const n=b.cross(c).normalize();
      visit(i,[n.x,n.y,n.z,n.dot(a)].map(v=>Math.round(v*10000)).join(","));
    }
  }
  function tintFeature(geometry,material,previous){
    const old=new Set(),base=material.color.clone(),accent=new T.Color("#488bd3");
    if(previous){
      const obj=loader.parse(previous.obj);
      for(const child of obj.children){
        planes(child.geometry,(_,plane)=>old.add(plane));child.geometry.dispose();child.material.dispose();
      }
    }
    const colors=new Float32Array(geometry.attributes.position.count*3);
    planes(geometry,(i,plane)=>{
      const color=old.has(plane)?base:accent;
      for(let j=0;j<3;j++)color.toArray(colors,(i+j)*3);
    });
    geometry.setAttribute("color",new T.BufferAttribute(colors,3));material.color.set(0xffffff);material.vertexColors=true;
  }
  let preview=false;
  function show(model, fitView=false,operation=null){
    preview=!!operation;
    clear();sceneModel=model;
    for(const inst of model.instances){
      const data=model.meshes[inst.key];if(!data)continue;
      const parsed=loader.parse(data.obj);
      const geom=toCreasedNormals(parsed.children[0].geometry,Math.PI/7);geom.computeBoundingBox();
      const steel=/^#(?:bf|c8)/i.test(inst.color);
      const mat=new T.MeshStandardMaterial({color:inst.color,metalness:steel?.87:.43,roughness:steel?.26:.39});
      if(operation?.key===inst.key)tintFeature(geom,mat,operation.previous);
      const mesh=new T.Mesh(geom,mat);mesh.userData=inst;mesh.castShadow=true;mesh.receiveShadow=true;
      const edge=new T.LineSegments(new T.EdgesGeometry(geom,27),new T.LineBasicMaterial({color:steel?0x435454:0x1b4947,transparent:true,opacity:steel?.55:.5}));
      mesh.add(edge);root.add(mesh);mesh.visible=preview||!isolated||mesh.userData.key===isolated;
    }
    select(preview?null:selected);
    const outside=preview&&root.children.some(m=>{
      const b=m.geometry.boundingBox;
      return [b.min.x,b.max.x].some(x=>[b.min.y,b.max.y].some(y=>[b.min.z,b.max.z].some(z=>{
        const p=V(x,y,z).project(camera);return Math.abs(p.x)>.97||Math.abs(p.y)>.97;
      })));
    });
    if(fitView||outside)fit();schedule();
  }
  let marker=null;
  function select(key,picked=null){
    if(marker){scene.remove(marker);marker.geometry.dispose();marker.material.dispose();marker=null}
    selected=key;
    for(const m of root.children){
      m.material.emissive.set(m.userData.key===key?0x224b38:0);
      m.children[0].material.color.set(m.userData.key===key?0x8de3b6:0x294747);
    }
    const mesh=root.children.find(m=>m.userData.key===key);
    if(mesh&&picked){
      if(picked.vertex){
        marker=new T.Mesh(new T.SphereGeometry(span/host.clientHeight*3/camera.zoom,12,8),new T.MeshBasicMaterial({color:0xffcf80,depthTest:false}));
        marker.position.fromArray(picked.vertex);
      }else if(picked.edge){
        marker=new T.Line(new T.BufferGeometry().setFromPoints(picked.edge.ends.map(p=>V(...p))),new T.LineBasicMaterial({color:0xffcf80,depthTest:false}));
      }else{
        const pos=mesh.geometry.attributes.position,verts=[],normal=V(...picked.normal),origin=V(...picked.point),a=V(),b=V(),c=V();
        for(let n=0;n<pos.count;n+=3){
          a.fromBufferAttribute(pos,n);b.fromBufferAttribute(pos,n+1);c.fromBufferAttribute(pos,n+2);
          if(Math.abs(a.clone().sub(origin).dot(normal))>.001)continue;
          if(b.clone().sub(a).cross(c.clone().sub(a)).normalize().dot(normal)<.99999)continue;
          verts.push(...a.toArray(),...b.toArray(),...c.toArray());
        }
        const g=new T.BufferGeometry();g.setAttribute("position",new T.Float32BufferAttribute(verts,3));
        marker=new T.Mesh(g,new T.MeshBasicMaterial({color:0x9bf0c2,transparent:true,opacity:.36,polygonOffset:true,polygonOffsetFactor:-2,polygonOffsetUnits:-2}));
      }
      marker.renderOrder=3;scene.add(marker);
    }
    schedule();
  }
  function isolate(key){isolated=key;for(const m of root.children)m.visible=!key||m.userData.key===key;fit();schedule()}
  function projected(p){const q=p.clone().project(camera);return {x:(q.x+1)*host.clientWidth/2,y:(1-q.y)*host.clientHeight/2}}
  function projectFeature(mesh,feature,point){
    point.add(V(...feature.centers[0]));
    for(const [rot,loc] of [...mesh.userData.transforms].reverse()){
      point.applyEuler(new T.Euler(...rot.map(T.MathUtils.degToRad),"ZYX")).add(V(...loc));
    }
    return projected(mesh.localToWorld(point));
  }
  function line(g,a,b){return svg("line",{x1:a.x,y1:a.y,x2:b.x,y2:b.y},g)}
  const axisWidget=document.querySelector(".axis svg"),cubeWidget=document.querySelector(".view-cube svg");
  function orientWidgets(){
    const inv=camera.quaternion.clone().invert();
    const direction=(p)=>p.clone().applyQuaternion(inv);
    axisWidget.replaceChildren();cubeWidget.replaceChildren();
    const axisNames=["X","Y","Z"],colors=["#eb907f","#88c99e","#7daeee"];
    for(let i=0;i<3;i++){
      const unit=V();unit.setComponent(i,1);const d=direction(unit),color=colors[i];
      svg("line",{x1:28,y1:27,x2:28+d.x*19,y2:27-d.y*19,stroke:color,"stroke-width":1.6},axisWidget);
      svg("text",{x:28+d.x*25,y:30-d.y*25,fill:color,"text-anchor":"middle","font-size":9},axisWidget).textContent=axisNames[i];
    }
    svg("circle",{cx:28,cy:27,r:2,fill:"#bcc8cd"},axisWidget);
    const names=[["左","右"],["前","后"],["下","上"]];
    for(let i=0;i<3;i++)for(const sign of [-1,1]){
      const normal=V();normal.setComponent(i,sign);const n=direction(normal);if(n.z<.001)continue;
      const other=[0,1,2].filter(k=>k!==i);
      const points=[[-1,-1],[1,-1],[1,1],[-1,1]].map(([a,b])=>{
        const p=normal.clone();p.setComponent(other[0],a);p.setComponent(other[1],b);
        const q=direction(p);return [32+q.x*17,29-q.y*17].join(",");
      }).join(" ");
      svg("polygon",{points,fill:["#ccdae6","#deebf5","#f4f9ff"][i],stroke:"#859298","stroke-width":.8},cubeWidget);
      svg("text",{x:32+n.x*17,y:32-n.y*17,fill:"#36526b","text-anchor":"middle","font-size":9},cubeWidget).textContent=names[i][Number(sign>0)];
    }
    const aligned=camera.position.clone().sub(controls.target).normalize().dot(V(...dirs[mode]).normalize())>.99999;
    document.getElementById("orientName").textContent=aligned?{iso:"等轴测",front:"前视图",top:"俯视图",right:"右视图"}[mode]:"自由视图";
  }
  function redraw(){
    overlay.replaceChildren();orientWidgets();if(!sceneModel)return;
    const pmap=Object.fromEntries(sceneModel.parameters.map(p=>[p.id,p]));
    function badge(g,x,y,text,key){
      const w=Math.max(44,text.length*7+12);
      svg("rect",{x:x-w/2,y:y-9,width:w,height:18},g);
      svg("text",{x,y:y+1},g).textContent=text;
      g.addEventListener("pointerdown",e=>e.stopPropagation());g.onclick=()=>callbacks.dimension(key);
    }
    if(dimensions&&!preview){
      const base=root.children.find(m=>m.visible && m.userData.features.some(f=>f.kind==="box"));
      if(base){
        const feature=base.userData.features.find(f=>f.kind==="box"&&f.values);
        const key=feature?.attrs.x;
        if(pmap[key]){
          const size=feature.values;
          const a=projectFeature(base,feature,V(-size.x/2,-size.y/2,-size.z/2));
          const c=projectFeature(base,feature,V(size.x/2,-size.y/2,-size.z/2));
          const a2={x:a.x-6,y:a.y+26},c2={x:c.x-6,y:c.y+26};
          const g=svg("g",{class:"dimension"},overlay);
          line(g,a,a2);line(g,c,c2);line(g,a2,c2);
          for(const p of [a2,c2])line(g,{x:p.x-3,y:p.y+4},{x:p.x+3,y:p.y-4});
          badge(g,(a2.x+c2.x)/2,(a2.y+c2.y)/2,pmap[key].number.toFixed(2),key);
        }
      }
      const inner=root.children.findLast(m=>m.visible&&m.userData.features.some(f=>f.kind==="ring"));
      if(inner){
        const f=inner.userData.features.find(f=>f.kind==="ring");
        const match=f.attrs.ri?.match(/^([a-zA-Z]\w*)\/2$/);
        if(match&&pmap[match[1]]&&f.attrs.axis==="y"){
          const r=pmap[match[1]].number/2;
          const a=projectFeature(inner,f,V(r*.71,-f.values.h/2,r*.71));
          const mid={x:a.x+39,y:a.y-38},end={x:mid.x+28,y:mid.y};
          const g=svg("g",{class:"dimension"},overlay);line(g,a,mid);line(g,mid,end);
          svg("circle",{cx:a.x,cy:a.y,r:2,fill:"#b3dcc7"},g);
          badge(g,end.x+18,end.y,"Ø"+pmap[match[1]].number.toFixed(2),match[1]);
        }
      }
    }
    for(const points of [...strokes,...(activeStroke?[activeStroke]:[])]){
      svg("polyline",{points:points.map(p=>{const v=p.world?projected(V(...p.world)):{x:p.u*host.clientWidth,y:p.v*host.clientHeight};return v.x+","+v.y}).join(" "),stroke:"#d35d13","stroke-width":2.6,fill:"none","stroke-linecap":"round","stroke-linejoin":"round"},overlay);
    }
  }
  function screen(e){
    const r=host.getBoundingClientRect();return {u:(e.clientX-r.left)/r.width,v:(e.clientY-r.top)/r.height};
  }
  function hit(p){
    ray.setFromCamera(new T.Vector2(p.u*2-1,1-p.v*2),camera);
    return ray.intersectObjects(root.children.filter(m=>m.visible),false)[0];
  }
  function binding(h){
    const instance=h.object.userData,local=h.point.clone();
    for(const [rot,loc] of instance.transforms||[]){
      const q=new T.Quaternion().setFromEuler(new T.Euler(...rot.map(T.MathUtils.degToRad),"ZYX"));
      local.sub(V(...loc)).applyQuaternion(q.invert());
    }
    const hits=[];
    for(const f of instance.features){
      if(!f.values||f.step>sceneModel.stage)continue;
      for(const c of f.centers||[]){
        const p=local.clone().sub(V(...c)).toArray(),v=f.values,ax="xyz".indexOf(f.attrs.axis||"z");
        const ids=attr=>(f.attrs[attr]||"").match(/[A-Za-z][A-Za-z0-9_]*/g)?.filter(k=>instance.dims.includes(k))||[];
        const test=(delta,attr)=>{const dims=ids(attr);if(dims.length&&delta<.2)hits.push({delta,dims,feature:f.name})};
        if(f.kind==="box"&&p.every((x,j)=>Math.abs(x)<=v["xyz"[j]]/2+.2)){
          p.forEach((x,j)=>test(Math.abs(Math.abs(x)-v["xyz"[j]]/2),"xyz"[j]));
        }
        if(f.kind==="ring"||f.kind==="cyl"){
          const radial=Math.hypot(...p.filter((_,j)=>j!==ax)),outer=v.ro??v.r;
          if(Math.abs(p[ax])<=v.h/2+.2){
            test(Math.abs(radial-outer),f.kind==="ring"?"ro":"r");if(v.ri)test(Math.abs(radial-v.ri),"ri");
          }
          if(radial<=outer+.2&&radial>=(v.ri||0)-.2)test(Math.abs(Math.abs(p[ax])-v.h/2),"h");
        }
        if(f.kind==="arch"){
          test(Math.abs(Math.abs(p[1])-v.depth/2),"depth");
          if(p[2]>=v.center)test(Math.abs(Math.hypot(p[0],p[2]-v.center)-v.radius),"radius");
        }
      }
    }
    hits.sort((a,b)=>a.delta-b.delta);return {dimensions:[...new Set(hits.flatMap(v=>v.dims))],feature:hits[0]?.feature||""};
  }
  function sample(e){const p=screen(e),h=hit(p);return {...p,world:h?h.point.toArray():null,part:h?.object.userData.key||null,...(h?binding(h):{})}}
  function pick(e){
    const p=screen(e),h=hit(p);if(!h)return null;
    const obj=h.object,data=obj.children[0].geometry.attributes.position;
    const point=V(),closest=V(),a=V(),b=V();let best=Infinity,edge=null,vertex=null,vertexDist=Infinity;
    const tol=span/(host.clientHeight*camera.zoom)*5;
    for(let i=0;i<data.count;i+=2){
      a.fromBufferAttribute(data,i);b.fromBufferAttribute(data,i+1);
      new T.Line3(a,b).closestPointToPoint(h.point,true,closest);
      const dist=closest.distanceTo(h.point);
      if(dist<best){best=dist;edge={length:a.distanceTo(b),ends:[a.toArray(),b.toArray()]}}
      for(const q of [a,b]){const d=q.distanceTo(h.point);if(d<vertexDist){vertexDist=d;vertex=q.toArray()}}
    }
    return {key:obj.userData.key,kind:vertexDist<tol*.7?"顶点":best<tol?"边":"面",point:h.point.toArray(),normal:h.face.normal.toArray(),edge:best<tol?edge:null,vertex:vertexDist<tol*.7?vertex:null,...binding(h)};
  }
  function captureAnnotation(points){
    renderer.render(scene,camera);
    const image=document.createElement("canvas"),ratio=Math.min(1,760/Math.max(host.clientWidth,host.clientHeight));
    image.width=Math.max(1,Math.round(host.clientWidth*ratio));image.height=Math.max(1,Math.round(host.clientHeight*ratio));
    const ctx=image.getContext("2d");ctx.fillStyle="#eef3f7";ctx.fillRect(0,0,image.width,image.height);
    ctx.drawImage(renderer.domElement,0,0,image.width,image.height);ctx.beginPath();
    points.forEach((p,i)=>ctx[i?"lineTo":"moveTo"](p.u*image.width,p.v*image.height));
    ctx.strokeStyle="#c85711";ctx.lineWidth=3;ctx.lineCap="round";ctx.stroke();
    return image.toDataURL("image/jpeg",.82);
  }
  const canvas=renderer.domElement;
  canvas.addEventListener("pointercancel",()=>{
    if(jointDrag){jointDrag.m.position.set(0,0,0);jointDrag.m.quaternion.identity();jointDrag=null}
    activeStroke=null;start=null;schedule();
  });
  canvas.addEventListener("pointerdown",e=>{
    if(e.button!==0||preview)return;
    start=[e.clientX,e.clientY];
    if(tool==="joint"){
      const h=hit(screen(e));if(!h)return;
      const m=h.object,inst=m.userData;
      if(inst.joint==="fixed"){callbacks.notice("所选实例为固定配合");return}
      const axis=V();axis[inst.axis]=1;
      const pivot=V(...inst.transforms.at(-1)[1]);
      const rotation=v=>new T.Quaternion().setFromEuler(new T.Euler(...v.map(T.MathUtils.degToRad),"ZYX"));
      if(inst.joint==="revolute"){
        const outer=[...inst.transforms.at(-1)[0]];
        for(let i=0;i<="xyz".indexOf(inst.axis);i++)outer[i]=0;
        axis.applyQuaternion(rotation(outer));
      }
      for(const [rot,loc] of inst.transforms.slice(0,-1).reverse()){
        const q=rotation(rot);axis.applyQuaternion(q);pivot.applyQuaternion(q).add(V(...loc));
      }
      const a=projected(pivot),b=projected(pivot.clone().add(axis));
      jointDrag={m,inst,axis,pivot,dx:b.x-a.x,dy:b.y-a.y,delta:0};canvas.setPointerCapture(e.pointerId);
    }
    if(tool==="annotate"){canvas.setPointerCapture(e.pointerId);activeStroke=[sample(e)];schedule()}
  });
  canvas.addEventListener("pointermove",e=>{
    if(jointDrag){
      const d=jointDrag,x=e.clientX-start[0],y=e.clientY-start[1];
      if(d.inst.joint==="slider"){
        d.delta=(x*d.dx+y*d.dy)/Math.max(.01,d.dx*d.dx+d.dy*d.dy);
        d.m.position.copy(d.axis).multiplyScalar(d.delta);
      }else{
        d.delta=x*.75;
        d.m.quaternion.setFromAxisAngle(d.axis,T.MathUtils.degToRad(d.delta));
        d.m.position.copy(d.pivot).sub(d.pivot.clone().applyQuaternion(d.m.quaternion));
      }schedule();
    }
    if(activeStroke&&activeStroke.length<256){activeStroke.push(sample(e));schedule()}
  });
  canvas.addEventListener("pointerup",e=>{
    if(jointDrag){
      const d=jointDrag;jointDrag=null;d.m.position.set(0,0,0);d.m.quaternion.identity();schedule();
      if(Math.abs(d.delta)>.01)callbacks.travel(d.inst,Number((d.inst.travel+d.delta).toFixed(2)));
    }else if(activeStroke){
      strokes=[activeStroke];activeStroke=null;
      callbacks.annotation({image:captureAnnotation(strokes[0]),points:strokes[0],camera:camera.position.toArray(),target:controls.target.toArray(),projection:camera.projectionMatrix.toArray(),viewMatrix:camera.matrixWorldInverse.toArray()});schedule();
    }else if(start&&Math.hypot(e.clientX-start[0],e.clientY-start[1])<4&&e.button===0&&tool!=="pan"){
      callbacks.pick(pick(e),tool==="measure");
    }start=null;
  });
  canvas.addEventListener("contextmenu",e=>{e.preventDefault();if(preview)return;const h=pick(e);if(h)callbacks.context(e,h)});
  function setTool(t){
    tool=t;controls.enabled=t!=="annotate"&&t!=="joint";
    controls.mouseButtons.LEFT=t==="pan"?T.MOUSE.PAN:T.MOUSE.ROTATE;
    canvas.style.cursor=t==="annotate"||t==="measure"?"crosshair":t==="pan"?"grab":"default";
  }
  controls.addEventListener("change",schedule);resize();orient("iso",true);
  renderer.setAnimationLoop(()=>{if(dirty){dirty=false;renderer.render(scene,camera);redraw()}});
  return {show,select,isolate,fit,orient,setTool,clearInk(){strokes=[];schedule()},toggleDims(){dimensions=!dimensions;schedule();return dimensions}};
}
