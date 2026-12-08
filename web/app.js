import {constructionPlayer,constructionStream} from './construction.js';
import {projectStore} from './project-store.js';
import {sketchbook} from './sketchbook.js';
import {mountWorkbench} from "./workbench.js";
import {viewport} from "./viewport.js";
const $=id=>document.getElementById(id);
const esc=v=>String(v??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const ico=(name,cls="")=>`<i data-lucide="${esc(name)}" class="${cls}"></i>`;
const icons=()=>window.lucide?.createIcons({attrs:{"aria-hidden":"true"}});
const pretty=v=>Number(v.toFixed(3)).toString();
const state={xml:"",files:{},model:null,selection:null,pick:null,parameter:null,annotation:null,tab:"model",tool:"select",isolated:null,fold:new Set(),partOpen:new Set(),undo:[],redo:[],busy:false,playing:false,run:0,onlineAI:false,messages:[]};
let bench,view, toastTimer, drawingURL, drawingVersion=0, example, fitted=false;
const storeKey="yigocad.project.v1";
function toast(message){$("toast").textContent=message;$("toast").hidden=false;clearTimeout(toastTimer);toastTimer=setTimeout(()=>$("toast").hidden=true,4600)}
function status(text){$("status").textContent=text}
async function request(path,data,binary=false){
  const response=await fetch("/api/"+path,data?{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(data)}:{});
  if(!response.ok){if(path==="plan"&&response.status===401)bench?.expired();const error=await response.json().catch(()=>({}));throw Error(typeof error.detail==="string"?error.detail:"请求失败 · "+response.status)}
  return binary?response.blob():response.json();
}
function snapshot(){return {xml:state.xml,files:{...state.files}}}
const disk=projectStore({request,snapshot,state,saved:$("saved")});
const saveLocal=()=>disk.write();
function stop(){state.playing=false;state.run++;if(state.model)timeline()}
async function work(fn,onError){
  if(state.busy){toast("正在重建，请稍候");return false}
  stop();state.busy=true;status("正在重建");try{await fn();status("内核就绪");return true}catch(e){toast(e.message);onError?.(e);status("操作未完成");return false}finally{state.busy=false}
}
async function commit(next,{undo=true,fit=false,model=null,persist=true}={}){
  const result=model||await request("build",next);
  if(undo){state.undo.push(snapshot());if(state.undo.length>40)state.undo.shift();state.redo=[]}
  state.xml=next.xml;state.files=next.files||{};state.model=result;
  if(!result.instances.some(i=>i.key===state.selection))state.selection=null;
  if(!result.instances.some(i=>i.key===state.isolated))state.isolated=null;
  state.pick=null;clearAnnotation();refresh(fit);if(persist)await saveLocal();
}
function refresh(fit=false){
  const m=state.model;
  $("crumb").textContent=m.name;$("viewName").textContent=selectedIsolated()?.name||m.name;
  $("modelMeta").innerHTML=esc(m.id)+' <span>/</span> '+(state.isolated?"PART":"ASSEMBLY");
  $("footerInfo").textContent=m.instances.filter(i=>i.live).length+" 个实例　 ·　 单位 mm";
  $("undo").disabled=!state.undo.length;$("redo").disabled=!state.redo.length;
  tree();parameters();timeline();view.show(m,fit||!fitted);if(Object.keys(m.meshes).length)fitted=true;
  if(state.tab==="drawing")loadDrawing();if(state.tab==="xml")sourcePanel();icons();
}
function current(){return state.model?.instances.find(i=>i.key===state.selection)}
function selectedIsolated(){return state.model?.instances.find(i=>i.key===state.isolated)}
function select(key,pick=null){
  state.selection=key;state.pick=pick;const inst=current();
  if(pick?.dimensions?.length)state.parameter=pick.dimensions[0];
  else if(!inst?.dims.includes(state.parameter))state.parameter=inst?.dims[0]||null;
  view.select(key,pick);tree();parameters();icons();
}
function tree(){
  const m=state.model;if(!m)return;
  const branches={kids:new Map(),items:[]};
  for(const inst of m.instances){
    let branch=branches;inst.groups.forEach((name,depth)=>{
      const id=inst.path.slice(0,depth+1).join(".");
      if(!branch.kids.has(id))branch.kids.set(id,{name,kids:new Map(),items:[]});branch=branch.kids.get(id);
    });branch.items.push(inst);
  }
  function branchHTML(node){
    let html="";
    for(const i of node.items){
      const open=state.partOpen.has(i.key);
      html+=`<div class="tree-wrap"><button class="fold" data-foldpart="${i.key}" title="展开特征">${ico(open?"chevron-down":"chevron-right")}</button><button class="tree-row ${state.selection===i.key?"sel":""} ${i.live?"":"missing"}" data-part="${i.key}">${ico("box","particon")}${esc(i.name)}<i class="state-dot"></i></button></div>`;
      if(open)html+='<div class="tree-branch">'+i.features.map((f,j)=>`<button class="tree-row" data-owner="${i.key}" data-ordinal="${j}" data-feature="${f.step}">${ico("spline","featureicon")}${esc(f.name)}</button>`).join("")+'</div>';
    }
    for(const [id,b] of node.kids){
      html+=`<button class="tree-row" data-group="${id}">${ico(state.fold.has(id)?"chevron-right":"chevron-down","chev")}${ico("boxes","groupicon")}${esc(b.name)}</button>`;
      if(!state.fold.has(id))html+='<div class="tree-branch">'+branchHTML(b)+'</div>';
    }return html;
  }
  $("tree").innerHTML=`<button class="tree-row root" data-group="root">${ico(state.fold.has("root")?"chevron-right":"chevron-down","chev")}${ico("component")}${esc(m.name)}</button>`+
  (state.fold.has("root")?"":'<div class="tree-branch">'+branchHTML(branches)+'</div>');icons();
}
$("tree").onclick=e=>{
  const b=e.target.closest("button");if(!b)return;
  if(b.dataset.part)select(b.dataset.part);
  else if(b.dataset.feature)goStage(+b.dataset.feature);
  else {const part=b.dataset.foldpart,group=b.dataset.group,s=part?state.partOpen:state.fold,id=part||group;s.has(id)?s.delete(id):s.add(id);tree()}
};
$("treeToggle").onclick=()=>{state.fold.has("root")?state.fold.delete("root"):state.fold.add("root");tree()};
$("tree").oncontextmenu=e=>{const b=e.target.closest("[data-part]");if(b){e.preventDefault();select(b.dataset.part);partMenu(e)}};
$("tree").ondblclick=e=>{const b=e.target.closest("[data-part]");if(b){select(b.dataset.part);inspectPart()}};
function parameters(){
  const inst=current();const params=state.model.parameters.filter(p=>!inst||inst.dims.includes(p.id));
  $("params").innerHTML=params.slice(0,4).map(p=>`<button class="param-row" data-dim="${esc(p.id)}"><span>${esc(p.name)}</span><span>${pretty(p.number)} <i>mm</i></span></button>`).join("")||'<span class="note">工程中尚无驱动参数</span>';
}
$("params").onclick=e=>{const b=e.target.closest("[data-dim]");if(b)editDimension(b.dataset.dim)};
function timeline(){
  const {steps,stage}=state.model;
  $("stepCount").textContent=String(stage).padStart(2,"0")+" / "+String(steps.length).padStart(2,"0");
  $("steps").innerHTML=steps.map((s,i)=>`<button class="step ${i+1===stage?"current":i+1>stage?"pending":""}" data-stage="${i+1}"><span class="step-top">${ico(s.icon||"box")}<small>${String(i+1).padStart(2,"0")}</small></span><b>${esc(s.name)}</b></button>`).join("");
  $("scrub").max=steps.length;$("scrub").value=stage;$("play").innerHTML=ico(state.playing?"pause":"play")+(state.playing?"暂停":"回放");icons();
}
async function stageAt(s,token){const result=await request("build",{...snapshot(),stage:s});if(token!==state.run)return;state.model=result;refresh()}
async function goStage(s){if(state.busy)return;stop();const token=state.run;try{await stageAt(s,token)}catch(e){toast(e.message)}}
$("steps").onclick=e=>{const b=e.target.closest("[data-stage]");if(b)goStage(+b.dataset.stage)};
$("scrub").oninput=e=>goStage(+e.target.value);
let stopPreview=null,chatTrace=null;
async function runConstruction(body,live,path=live?"plan/live":"construction"){
  const original=state.model,oldOpen=state.partOpen,oldTool=state.tool;
  const controller=new AbortController();
  const panels=document.querySelectorAll(".workspace>.left,.tabs,.history,.compose-area,.top,.ribbon,#chatReset");
  let player=null,locked=false;
  function phase(text){
    status(text);
    if(live&&path==="plan/live")$("pendingPhase").textContent=text;
  }
  function show(model,feature,previous,fit){
    state.model=model;
    if(feature)state.partOpen.add(feature.key);
    tree();parameters();timeline();
    if(feature){
      const key=CSS.escape(feature.key);
      const row=$("tree").querySelector('[data-owner="'+key+'"][data-ordinal="'+feature.ordinal+'"]')||
                $("tree").querySelector('[data-part="'+key+'"]');
      row?.classList.add("building-feature");
      if(path==="plan/live")chatTrace?.add("feature-"+feature.key+"-"+feature.ordinal,feature.name,
        feature.part+" · 已重建，网格已送入视口");
    }
    $("viewName").textContent=model.name;
    $("footerInfo").textContent=Object.keys(model.meshes).length+" 个可见实例 · 单位 mm";
    view.show(model,fit,{key:feature?.key,previous});
  }
  try{
    for await(const event of constructionStream(path,body,controller.signal,()=>bench.expired())){
      if(controller.signal.aborted)break;
      if(event.type==="error")throw Error(event.message);
      if(event.type==="activity"){
        chatTrace?.add(event.key,event.title,event.detail);
        phase(event.title);
      }else if(event.type==="retry"){
        chatTrace?.retry(event.message);
        player?.dispose();player=null;state.model=original;refresh();phase(event.message);
      }else if(event.type==="begin"){
        if(!locked){
          locked=true;await tab("model");setTool("select");
          state.partOpen=new Set(oldOpen);panels.forEach(p=>p.inert=true);
        }
        player=constructionPlayer({live,show,onPhase:phase,onExit:()=>controller.abort()});
        stopPreview=()=>$("constructionExit").click();
        player.begin(event);
      }else if(event.type==="feature"){
        await player.feature(event);
      }else if(event.type==="done"){
        const model=player?.finalModel();
        player?.complete();
        if(player&&!live)await player.exited;
        if(player&&live)await new Promise(r=>setTimeout(r,450));
        return {...event,model};
      }
    }
    if(!controller.signal.aborted)throw Error("构建连接中断，未收到完成事件");
  }catch(error){
    if(!controller.signal.aborted)throw error;
  }finally{
    player?.dispose();stopPreview=null;
    if(locked){
      panels.forEach(p=>p.inert=false);state.model=original;state.partOpen=oldOpen;
      refresh();view.select(state.selection);setTool(oldTool);
    }
  }
}
const replay=()=>work(()=>runConstruction(snapshot(),false));
$("play").onclick=replay;
$("constructionOpen").onclick=replay;
function modal(title,body){$("dialogBody").onclick=null;$("dialogTitle").textContent=title;$("dialogBody").innerHTML=body;if(!$("dialog").open)$("dialog").showModal();icons()}
$("closeDialog").onclick=()=>$("dialog").close();
$("dialog").addEventListener("click",e=>{if(e.target===$("dialog"))$("dialog").close()});
function doc(text){return new DOMParser().parseFromString(text,"application/xml")}
function serialized(d){return new XMLSerializer().serializeToString(d)}
function mapProject(fn){
  const next=snapshot(),all=[["",next.xml],...Object.entries(next.files)];let found=false;
  for(const [name,txt] of all){const d=doc(txt);if(fn(d,name)){found=true;if(name)next.files[name]=serialized(d);else next.xml=serialized(d)}}
  if(!found)throw Error("未找到对应 XML 元素");return next;
}
function editDimension(key){
  const p=state.model.parameters.find(p=>p.id===key);if(!p)return;
  state.parameter=key;
  modal(p.name,`<form id="dimForm"><label class="field"><span>驱动表达式 <small>${esc(key)}</small></span><input id="dimValue" value="${esc(p.value)}" required></label><p class="note">当前值 ${pretty(p.number)} mm，可输入数值或变量表达式。</p><div class="dialog-actions"><button class="btn primary">应用并重建</button></div></form>`);
  $("dimValue").select();$("dimForm").onsubmit=async e=>{e.preventDefault();const ok=await work(async()=>commit(mapProject(d=>{
    const n=[...d.querySelectorAll("parameters > param")].find(n=>n.getAttribute("id")===key);if(!n)return false;n.setAttribute("value",$("dimValue").value.trim());return true;
  })));if(ok)$("dialog").close()};
}
$("paramsAll").onclick=()=>{modal("工程参数",state.model.parameters.map(p=>`<button class="param-row" data-dim="${p.id}"><span>${esc(p.name)} <small class="note">${p.id}</small></span><span>${esc(p.value)} · ${pretty(p.number)} mm</span></button>`).join("")||"工程中尚无参数");$("dialogBody").onclick=e=>{const b=e.target.closest("[data-dim]");if(b)editDimension(b.dataset.dim)}};
function menu(x,y,items){
  const el=$("menu");el.innerHTML="";
  for(const [icon,name,run] of items){const b=document.createElement("button");b.innerHTML=ico(icon)+esc(name);b.onclick=()=>{el.hidden=true;run()};el.append(b)}
  el.hidden=false;el.style.left=Math.max(4,Math.min(x,innerWidth-el.offsetWidth-7))+"px";el.style.top=Math.max(4,Math.min(y,innerHeight-el.offsetHeight-7))+"px";icons();
}
function btnMenu(id,items){const b=$(id).getBoundingClientRect();menu(b.left,b.bottom+5,items)}
document.addEventListener("pointerdown",e=>{if(!e.target.closest("#menu,#files,#export,#orientation"))$("menu").hidden=true});
function partMenu(e){const i=current();if(!i)return;menu(e.clientX,e.clientY,[["scan","进入零件",inspectPart],["drafting-compass","查看零件截面草图",()=>sketch(i)],["file-image","零件工程图",()=>{isolate(i.key);tab("drawing")}],["ruler","驱动尺寸",()=>smart()],...(i.joint!=="fixed"?[["move-3d","编辑装配自由度",joint]]:[]),["layers-3","返回装配",()=>isolate(null)]])}
function isolate(key){state.isolated=key;view.isolate(key);$("viewName").textContent=selectedIsolated()?.name||state.model.name;$("modelMeta").innerHTML=esc(state.model.id)+' <span>/</span> '+(key?"PART":"ASSEMBLY");if(state.tab==="drawing")loadDrawing();hint()}
function inspectPart(){const i=current();if(!i)return;isolate(i.key);state.partOpen.add(i.key);tree();tab("model")}
function setTravel(i,value){return work(()=>commit(mapProject((d,name)=>{if(name)return false;let n=d.querySelector("assembly");for(const index of i.path)n=n.children[index];n.setAttribute("travel",String(value));return true})))}
function joint(){const i=current();if(!i)return;
  modal("装配自由度",`<form id="jointForm"><label class="field">${esc(i.name)} · ${i.axis.toUpperCase()} 轴${i.joint==="revolute"?"旋转 °":"滑动 mm"} <input id="travel" type="number" step="any" value="${i.travel}" required></label><div class="dialog-actions"><button class="btn primary">更新配合</button></div></form>`);
  $("jointForm").onsubmit=async e=>{e.preventDefault();const ok=await setTravel(i,$("travel").value);if(ok)$("dialog").close()};
}
function smart(){
  const i=current();if(!i)return;const hit=state.pick;
  const info=hit?(`<p class="note">${esc(hit.feature||i.name)} · ${esc(hit.kind)} · XYZ (${(hit.vertex||hit.point).map(pretty).join(", ")}) mm${hit.edge&&!hit.vertex?" · 边长 "+pretty(hit.edge.length)+" mm":""}</p>`):"";
  const keys=[...new Set([...(hit?.dimensions||[]),...i.dims])];
  modal(i.name+" · 智能尺寸",info+keys.map(k=>{const p=state.model.parameters.find(p=>p.id===k);return `<button class="param-row" data-dim="${k}"><span>${esc(p.name)} ${hit?.dimensions?.includes(k)?'<small class="note">命中尺寸</small>':""}</span><span>${pretty(p.number)} mm</span></button>`}).join(""));
  $("dialogBody").onclick=e=>{const b=e.target.closest("[data-dim]");if(b)editDimension(b.dataset.dim)};
}
function sketch(i){
  const data=state.model.meshes[i.key];if(!data){toast("当前历史位置尚未生成该零件");return}
  const coords=[],faces=[];
  for(const s of data.obj.split("\n")){const v=s.trim().split(/\s+/);if(v[0]==="v")coords.push(v.slice(1).map(Number));if(v[0]==="f")faces.push(v.slice(1).map(t=>parseInt(t)-1))}
  const f=i.features[0],axis=f.kind==="arch"||f.attrs.axis==="y"?1:f.attrs.axis==="x"?0:2;
  const [u,v]=[0,1,2].filter(k=>k!==axis);const ext=k=>[Math.min(...coords.map(p=>p[k])),Math.max(...coords.map(p=>p[k]))];
  const [xmin,xmax]=ext(u),[ymin,ymax]=ext(v),a=ext(axis),cut=(a[0]+a[1])/2+.000001;
  const scale=Math.min(320/(xmax-xmin||1),165/(ymax-ymin||1)),x=p=>35+(p[u]-xmin)*scale,y=p=>205-(p[v]-ymin)*scale;
  let lines="";
  for(const face of faces){const points=[];for(let j=0;j<face.length;j++){const a=coords[face[j]],b=coords[face[(j+1)%face.length]];
    if((a[axis]>cut)===(b[axis]>cut))continue;const t=(cut-a[axis])/(b[axis]-a[axis]);points.push(a.map((n,k)=>n+(b[k]-n)*t))}
    if(points.length>=2)lines+=`M${x(points[0])} ${y(points[0])}L${x(points[1])} ${y(points[1])}`;
  }
  modal(i.name+" · 截面草图",`<svg viewBox="0 0 400 250" style="width:100%;background:#f2f6fa;border-radius:5px"><path d="${lines}" stroke="#26629a" stroke-width="1.5" fill="none"/><path d="M35 214v14m0-5h${(xmax-xmin)*scale}m0-9v14" stroke="#637e95" fill="none"/><text x="${35+(xmax-xmin)*scale/2}" y="242" fill="#294b69" font-size="12" text-anchor="middle">${pretty(xmax-xmin)} mm</text></svg><p class="note">${"XYZ"[axis]} = ${pretty(cut)} mm · 截面高度 ${pretty(ymax-ymin)} mm</p>`+i.dims.map(k=>`<button class="ghost" data-dim="${k}">${esc(state.model.parameters.find(p=>p.id===k).name)} ↗</button>`).join(""));
  $("dialogBody").onclick=e=>{const b=e.target.closest("[data-dim]");if(b)editDimension(b.dataset.dim)};
}
function hint(){const el=$("viewHint");el.replaceChildren();if(state.isolated){const b=document.createElement("button");b.textContent="← 返回装配";b.onclick=()=>isolate(null);el.append(b)}
  if(state.tool==="joint")el.append("拖动可动实例调整配合位置");if(state.tool==="annotate")el.append(" 在模型上拖动画线，随后输入修改要求");if(state.tool==="measure")el.append(" 点击顶点、边或面查看尺寸")}
function setTool(t){state.tool=t;view.setTool(t);document.querySelectorAll("[data-command]").forEach(b=>b.classList.toggle("chosen",b.dataset.command===t));hint();for(const b of $("tools").querySelectorAll("[data-tool]"))b.classList.toggle("active",b.dataset.tool===t)}
function toolbar(){
  const list=[["select","mouse-pointer-2","选择 / 拖动旋转"],["pan","hand","平移"],["joint","move-3d","拖动装配自由度"],["fit","scan","适应视图"],null,["measure","ruler","智能尺寸"],["annotate","pencil-line","视图标注"],["dims","dimension","尺寸可见性"]];
  $("tools").innerHTML=list.map(v=>v?`<button data-tool="${v[0]}" title="${v[2]}" aria-label="${v[2]}">${ico(v[1]==="dimension"?"scan-line":v[1])}</button>`:'<span class="sep"></span>').join("");
  $("tools").onclick=e=>{const b=e.target.closest("button");if(!b)return;const t=b.dataset.tool;if(t==="fit")view.fit();else if(t==="dims"){const on=view.toggleDims();b.style.opacity=on?"1":".45"}else setTool(t)};setTool("select");icons();
}
$("orientation").onclick=()=>btnMenu("orientation",[["box","等轴测","iso"],["square","前视图","front"],["square","俯视图","top"],["square","右视图","right"]].map(([i,n,d])=>[i,n,()=>{view.orient(d);$("orientName").textContent=n}]));
function clearAnnotation(){state.annotation=null;$("annotationChip").hidden=true;view?.clearInk()}
function annotation(a){state.annotation=a;select(null);const h=a.points.find(p=>p.part);if(h){select(h.part);if(h.dimensions?.length)state.parameter=h.dimensions[0]}const param=state.model.parameters.find(p=>p.id===state.parameter);$("annotationChip").innerHTML=ico("pencil-line")+" 视图标注"+(param?" · "+esc(param.name):"")+" <button id='removeInk' title='移除标注'>×</button>";$("annotationChip").hidden=false;$("removeInk").onclick=clearAnnotation;setTool("select");$("prompt").focus();icons()}
$("attach").onclick=()=>{tab("model");setTool("annotate")};
async function tab(t){
  $("sketchPane").hidden=t!=="sketch";$("view").hidden=t==="sketch";
  state.tab=t;document.querySelectorAll(".tab").forEach(b=>b.classList.toggle("active",b.dataset.tab===t));$("sheet").hidden=t!=="drawing";$("source").hidden=t!=="xml";
  if(t==="drawing")await loadDrawing();if(t==="xml")sourcePanel();
}
document.querySelectorAll(".tab[data-tab]").forEach(b=>b.onclick=()=>tab(b.dataset.tab));
async function loadDrawing(){const version=++drawingVersion;const i=selectedIsolated();
  $("sheetTitle").textContent=(i?.name||state.model.name)+" · 工程图";
  $("drawingImg").removeAttribute("src");
  if(!Object.keys(state.model.meshes).length){$("sheetTitle").textContent="此步骤暂无实体";return}
  try{const blob=await request("export",{...snapshot(),stage:state.model.stage,format:"svg",part:state.isolated},true);if(version!==drawingVersion)return;if(drawingURL)URL.revokeObjectURL(drawingURL);drawingURL=URL.createObjectURL(blob);$("drawingImg").src=drawingURL}catch(e){toast(e.message)}
}
function sourcePanel(){const last=$("xmlFile").value;$("xmlFile").innerHTML='<option value="">主工程 XML</option>'+Object.keys(state.files).map(k=>`<option value="${esc(k)}">${esc(k)}</option>`).join("");$("xmlFile").value=last in state.files?last:"";$("xmlFile").onchange=()=>$("xmlText").value=state.files[$("xmlFile").value]??state.xml;$("xmlFile").onchange()}
$("applyXml").onclick=()=>work(async()=>{
  const draft=snapshot(),file=$("xmlFile").value,source=$("xmlText").value;
  if(file)draft.files[file]=source;else draft.xml=source;
  try{
    const result=await runConstruction(draft,true,"construction");
    await commit(draft,{model:result.model});toast("XML 已重建");
  }catch(error){
    await tab("xml");$("xmlFile").value=file;$("xmlText").value=source;throw error;
  }
});
function download(blob,name){const a=document.createElement("a");const url=URL.createObjectURL(blob);a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),30000)}
async function exportAs(fmt){try{const part=state.isolated,blob=await request("export",{...snapshot(),stage:state.model.stage,format:fmt,part},true);download(blob,(selectedIsolated()?.name||state.model.name)+"."+fmt);toast("已生成 "+fmt.toUpperCase()+" 文件")}catch(e){toast(e.message)}}
$("saveDrawing").onclick=()=>exportAs("svg");
$("export").onclick=()=>btnMenu("export",[["printer","STL 打印模型",()=>exportAs("stl")],["box","STEP 实体模型",()=>exportAs("step")],["file-image","SVG 工程图",()=>exportAs("svg")],["file-code-2","下载工程包（含对话）",downloadProject],["code","下载主工程 XML",()=>download(new Blob([state.xml],{type:"application/xml"}),state.model.id+".xml")]]);
function downloadProject(){download(new Blob([JSON.stringify(disk.bundle(),null,2)],{type:"application/json"}),state.model.id+".yigo.json")}
async function savedLocation(force=false){
  if(!disk.current||state.busy)return;
  try{
    if(force){if(!await saveLocal())throw Error($("saved").title)}else await disk.flush();
    modal("工程保存位置",`<p>工程、引用的 XML 和全部对话已写入以下文件。</p><input class="disk-path" aria-label="工程完整路径" readonly value="${esc(disk.current.path)}"><div class="dialog-actions"><button id="copyPath" class="btn">复制路径</button><button class="btn" id="downloadCopy">下载副本</button>${navigator.userAgent.includes("Windows")?'<button class="btn primary" id="revealProject">在文件夹中显示</button>':""}</div>`);
    if($("revealProject"))$("revealProject").onclick=()=>request("projects/reveal",{id:disk.current.id}).catch(err=>toast(err.message));
    $("copyPath").onclick=()=>navigator.clipboard.writeText(disk.current.path).then(()=>toast("已复制路径")).catch(()=>document.querySelector(".disk-path").select());
    $("downloadCopy").onclick=downloadProject;
  }catch(err){toast(err.message)}
}
$("saved").onclick=()=>savedLocation();
async function replaceProject(next,demo=false,fromDisk=false){
  return work(async()=>{
    await disk.flush();
    const model=await request("build",{xml:next.xml,files:next.files||{}});
    disk.attach(next,fromDisk);
    state.undo=[];state.redo=[];state.selection=null;state.isolated=null;view.isolate(null);
    await commit(next,{model,undo:false,fit:true,persist:false});
    if(demo)demoChat();else renderChat();
    if(!fromDisk)await saveLocal();
    tab("model");
  });
}
async function recentProjects(){
  try{
    const {items,folder}=await request("projects");
    modal("本机工程",`<p class="note disk-folder">${esc(folder)}</p><div class="history-list">${items.map(p=>`<button data-project="${esc(p.id)}"><b>${esc(p.name)}</b><small>${esc(new Date(p.updated).toLocaleString())}${p.id===disk.current?.id?" · 当前工程":""}</small></button>`).join("")||"尚无已保存工程"}</div>`);
    $("dialogBody").onclick=async e=>{
      const id=e.target.closest("[data-project]")?.dataset.project;if(!id||state.busy)return;
      try{await disk.flush();const data=await request("projects/"+id);if(await replaceProject(data,false,true))$("dialog").close()}catch(err){toast(err.message)}
    };
  }catch(err){toast(err.message)}
}
$("files").onclick=()=>btnMenu("files",[["file-plus-2","新建空白工程",()=>replaceProject({xml:'<project id="YIGO-001" name="未命名工程" unit="mm"><parameters/><stages><step name="工程原点" icon="axis-3d"/></stages><parts/><assembly/></project>',files:{}})],["history","本机工程",recentProjects],["folder-open","打开 XML / 工程包",()=>$("importFile").click()],["save","保存工程到磁盘",()=>savedLocation(true)],["download","下载工程包（含对话）",downloadProject],["move-3d","打开滑台联动示例",async()=>replaceProject(await request("slide"))],["component","打开轴承示例",()=>replaceProject({xml:example.xml,files:{}},true)]]);
$("importFile").onchange=async e=>{try{const files=[...e.target.files];if(!files.length)return;
  if(files.length===1&&files[0].name.endsWith(".json")){const next=JSON.parse(await files[0].text());await replaceProject(next);return}
  const entries=await Promise.all(files.map(async f=>[f.name,await f.text()]));const refs=new Set(entries.flatMap(([,s])=>[...doc(s).querySelectorAll("include")].map(n=>n.getAttribute("href"))));
  const main=entries.filter(([name,s])=>!refs.has(name)&&doc(s).documentElement.tagName==="project");if(main.length!==1)throw Error("请选择一个主工程及其引用的 XML 文件");
  await replaceProject({xml:main[0][1],files:Object.fromEntries(entries.filter(e=>e!==main[0]))});
}catch(err){toast(err.message)}finally{e.target.value=""}};
async function historyMove(dir){const a=state[dir],b=state[dir==="undo"?"redo":"undo"];if(!a.length)return;
  await work(async()=>{const prior=snapshot();await commit(a.at(-1),{undo:false});b.push(prior);a.pop();refresh()})}
$("undo").onclick=()=>historyMove("undo");$("redo").onclick=()=>historyMove("redo");
function activityHistory(rows){
  if(!Array.isArray(rows)||!rows.length)return "";
  const items=rows.map(r=>`<li><time>${esc(r.seconds)} s</time><span><b>${esc(r.title)}</b>${r.detail?`<small>${esc(r.detail)}</small>`:""}</span></li>`).join("");
  return `<details class="agent-log"><summary>执行记录 · ${rows.length} 项</summary><ol>${items}</ol></details>`;
}
function renderChat(){
  $("messages").innerHTML=state.messages.map(m=>`<article class="msg ${m.role}"><div class="msg-head"><span class="${m.role==="user"?"user":"bot"}-symbol">${ico(m.role==="user"?"user-round":"sparkles")}</span>${m.role==="user"?"你":"意构助手"}<small>${esc(m.label||"")}</small></div><div class="bubble">${esc(m.text)}</div>${m.features?`<div class="build-card"><div class="card-title">${ico("circle-check")}<b>装配构建完成</b></div>${m.features.map(f=>`<div class="checkrow">${ico("check")}${esc(f)}</div>`).join("")}<div class="card-foot"><span>${esc(m.id)}.xml</span><span>${m.count} 个实例</span></div></div>`:""}${activityHistory(m.activity)}</article>`).join("");icons();$("chat").scrollTop=$("chat").scrollHeight;
}
function showChatActivity(model,phase){
  const started=performance.now();
  const send=$("composer").querySelector(".send");
  const rows=[],nodes=new Map(),list=$("pendingLog");
  let attempt=0,lastSignal=started;
  list.replaceChildren();$("pendingDetails").open=true;
  function add(key,title,detail=""){
    const id=attempt+":"+key,chat=$("chat");
    const pinned=chat.scrollHeight-chat.scrollTop-chat.clientHeight<36;
    lastSignal=performance.now();
    let item=nodes.get(id);
    if(!item){
      const node=document.createElement("li"),time=document.createElement("time"),body=document.createElement("span");
      const heading=document.createElement("b"),description=document.createElement("small");
      body.append(heading,description);node.append(time,body);list.append(node);
      const record={seconds:Math.floor((lastSignal-started)/1000),title,detail};
      rows.push(record);item={node,time,heading,description,record};nodes.set(id,item);
    }
    item.record.title=title;item.record.detail=detail;item.time.textContent=item.record.seconds+" s";
    item.heading.textContent=title;item.description.textContent=detail;item.description.hidden=!detail;
    if(pinned)chat.scrollTop=chat.scrollHeight;
  }
  chatTrace={add,rows,retry(message){add("retry","方案需要修正",message);attempt++}};
  add("submitted","已提交建模请求",model);
  $("pendingModel").textContent=model;
  $("pendingTime").textContent="0 秒";
  $("chatPending").hidden=false;
  $("pendingPhase").textContent=phase;
  $("chat").scrollTop=$("chat").scrollHeight;
  send.disabled=true;
  $("chatReset").disabled=true;
  const timer=setInterval(()=>{
    const elapsed=Math.floor((performance.now()-started)/1000);
    const idle=Math.floor((performance.now()-lastSignal)/1000);
    $("pendingTime").textContent=elapsed+" 秒";
    $("pendingIdle").hidden=idle<8;
    $("pendingIdle").textContent=idle>=8?"距上次进度更新 "+idle+" 秒":"";

  },1000);
  return ()=>{
    clearInterval(timer);$("pendingIdle").hidden=true;chatTrace=null;
    $("chatPending").hidden=true;
    send.disabled=false;
    $("chatReset").disabled=false;
  };
}
function demoChat(){state.messages.push({role:"user",label:"示例",text:"建立一个带四个安装孔的轴承支座，轴孔直径 28 mm，底座长度 120 mm。"},{role:"assistant",label:"示例",text:"已建立参数化装配。轴承内外圈与座孔共享尺寸，可以在视图中直接修改。",features:["底座拉伸与四孔阵列","支承座体与同轴座孔","轴承内外圈与密封圈装配"],id:"BRG-001",count:5});renderChat()}
$("chatReset").onclick=()=>{
  if(state.busy||!disk.current)return;
  if(state.messages.length){disk.startChat();renderChat();clearAnnotation();saveLocal()}
  $("prompt").focus();
};
$("chatHistory").onclick=()=>{
  if(state.busy||!disk.current)return;
  const current=disk.current;
  modal("对话历史",`<p class="note">${esc(state.model.name)}</p><div class="history-list">${current.threads.map(t=>{
    const title=t.messages.find(m=>m.role==="user")?.text||"新对话";
    return `<button data-chat="${esc(t.id)}"><b>${esc(title.slice(0,80))}</b><small>${t.messages.length} 条消息${t.id===current.activeChat?" · 当前对话":""}</small></button>`;
  }).join("")}</div>`);
  $("dialogBody").onclick=e=>{const id=e.target.closest("[data-chat]")?.dataset.chat;if(id){disk.switchChat(id);renderChat();clearAnnotation();saveLocal();$("dialog").close()}};
};
$("quick").innerHTML=[["ruler","修改尺寸","把底座长度改为 140"],["box","添加零件","添加 40×20×8 的长方体"]].map(([i,n,v])=>`<button data-prompt="${v}">${ico(i)}${n}</button>`).join("");
$("quick").onclick=e=>{const b=e.target.closest("button");if(b){$("prompt").value=b.dataset.prompt;$("prompt").focus()}};
$("prompt").onkeydown=e=>{if(e.key==="Enter"&&!e.shiftKey&&!e.isComposing){e.preventDefault();$("composer").requestSubmit()}};
$("composer").onsubmit=e=>{e.preventDefault();sendMessage($("prompt").value.trim())};
async function sendMessage(message,sketches){
  if(!message||state.busy||!bench||!state.model)return;
  if(sketches&&!state.onlineAI)throw Error("请先通过模型设置连接 API 模型。");
  const context={selection:state.selection,hit:state.pick,parameter:state.parameter,annotation:state.annotation,history:state.messages.slice(-8).map(m=>({role:m.role,text:m.text}))};
  if(sketches)await tab("model");
  state.messages.push({role:"user",text:message,label:sketches?sketches.sketches.map(s=>s.name).join("、"):state.annotation?"附视图标注":""});renderChat();if(!sketches)$("prompt").value="";
  saveLocal();
  const model=bench.modelName();
  const finishActivity=showChatActivity(model,state.onlineAI?"正在提交模型请求…":"正在解析本地指令…");
  try{
    await work(async()=>{
      status("正在生成建模计划");
      const next=await runConstruction({...snapshot(),message,context:{...bench.context(context),...sketches},provider:bench.token()},true);
      if(next.model)await commit({xml:next.xml,files:next.files},{model:next.model,persist:false});
      chatTrace.add("complete",next.model?"已提交工程修改":"已完成回复");
      state.messages.push({role:"assistant",text:next.message,label:model,activity:chatTrace.rows});
    },err=>{
      if(!sketches&&!$("prompt").value)$("prompt").value=message;
      chatTrace.add("error","执行失败",err.message);
      state.messages.push({role:"assistant",text:"处理失败："+err.message,label:model,activity:chatTrace.rows});
    });
  }finally{
    finishActivity();renderChat();await saveLocal();
  }
};
sketchbook({$,send:sendMessage});
document.addEventListener("keydown",e=>{if(stopPreview){if(e.key==="Escape")stopPreview();return}if(e.key==="Escape"){$("menu").hidden=true;if(!$("dialog").open){setTool("select");if(state.isolated)isolate(null)}}if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==="z"&&!e.target.closest("textarea,input")){e.preventDefault();historyMove(e.shiftKey?"redo":"undo")}});
async function init(){icons();try{
  view=viewport($("render"),$("overlay"),{pick:(h,measure)=>{select(h?.key||null,h);if(h){status(h.kind+" · "+current().name);if(measure)smart()}},context:(e,h)=>{select(h.key,h);partMenu(e)},dimension:editDimension,annotation,travel:setTravel,notice:toast});
  toolbar();example=await request("example");state.onlineAI=example.ai;$("aiMode").textContent=example.ai?"AI 模型已连接":"本地指令";
  bench=mountWorkbench({state,$,icons,ico,esc,modal,request,work,commit,snapshot,setTool,tab,toast,btnMenu,environment:example});
  const {data,fromDisk}=await disk.initial(storeKey);
  const next=data||{xml:example.xml,files:{}};
  await commit(next,{undo:false,fit:true,persist:false});
  disk.attach(next,fromDisk);
  if(data)renderChat();else demoChat();
  if(!fromDisk)await saveLocal();
  status("内核就绪");
}catch(e){status("加载失败");toast(e.message);console.error(e)}}
init();
