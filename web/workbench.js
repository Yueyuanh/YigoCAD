// Workbench panels, model connections, and mechanical reference tools.
const storage=(store,key,fallback)=>{
  try{return JSON.parse(store.getItem(key))??fallback}catch{return fallback}
};
const write=(store,key,value)=>store.setItem(key,JSON.stringify(value));
const presets={
  OpenAI:["openai","https://api.openai.com/v1"],DeepSeek:["openai","https://api.deepseek.com/v1"],
  Anthropic:["anthropic","https://api.anthropic.com/v1"],Ollama:["openai","http://127.0.0.1:11434/v1"],
  "自定义":["openai",""]
};
function setupLayout({$,btnMenu}){
  const host=document.querySelector(".workspace"),key="yigocad.layout.v2";
  let layout=storage(localStorage,key,{fold:{},sizes:{}});
  const titles={left:"模型浏览器",right:"意构助手",params:"驱动参数",history:"建模时间线"};
  const names=Object.keys(titles),vertical=name=>name==="left"||name==="right";
  function bounds(name){
    if(vertical(name))return [150,Math.max(155,Math.min(520,innerWidth*.39))];
    return name==="history"?[90,Math.max(100,host.clientHeight*.4)]:[96,Math.max(116,Math.min(500,innerHeight*.53))];
  }
  function apply(){
    for(const name of names){
      host.classList.toggle("fold-"+name,!!layout.fold[name]);
      const size=layout.sizes[name],[low,high]=bounds(name);
      if(size)host.style.setProperty("--"+name,Math.max(low,Math.min(high,size))+"px");
      else host.style.removeProperty("--"+name);
      document.querySelectorAll('[data-fold="'+name+'"]').forEach(b=>b.setAttribute("aria-expanded",String(!layout.fold[name])));
    }
    document.body.classList.toggle("hide-ribbon",!!layout.fold.ribbon);
  }
  function toggle(name){layout.fold[name]=!layout.fold[name];apply();write(localStorage,key,layout)}
  document.querySelectorAll("[data-fold]").forEach(b=>b.onclick=()=>toggle(b.dataset.fold));
  document.querySelectorAll("[data-size]").forEach(el=>{
    const name=el.dataset.size,horizontal=!vertical(name),side=name==="left"?1:-1;
    el.tabIndex=0;el.setAttribute("role","separator");el.setAttribute("aria-label","调整"+titles[name]);
    el.setAttribute("aria-orientation",horizontal?"horizontal":"vertical");
    const base=()=>el.parentElement.getBoundingClientRect()[horizontal?"height":"width"];
    const setSize=v=>{const [low,high]=bounds(name);layout.sizes[name]=Math.round(Math.max(low,Math.min(high,v)));apply()};
    el.onpointerdown=e=>{
      const start=horizontal?e.clientY:e.clientX,begin=base();el.setPointerCapture(e.pointerId);el.classList.add("dragging");
      el.onpointermove=p=>setSize(begin+side*((horizontal?p.clientY:p.clientX)-start));
      el.onlostpointercapture=()=>{el.onpointermove=null;el.classList.remove("dragging");write(localStorage,key,layout)};
      e.preventDefault();
    };
    el.onkeydown=e=>{const delta={ArrowLeft:-10,ArrowUp:-10,ArrowRight:10,ArrowDown:10}[e.key];if(delta){e.preventDefault();setSize(base()+side*delta);write(localStorage,key,layout)}};
  });
  const layoutMenu=id=>btnMenu(id,[...names.map(n=>["panel-top", (layout.fold[n]?"展开":"折叠")+titles[n],()=>toggle(n)]),
    ["maximize-2","专注视口",()=>{layout.fold={left:true,right:true,history:true,ribbon:true};apply();write(localStorage,key,layout)}],
    ["rotate-ccw","恢复默认布局",()=>{layout={fold:{},sizes:{}};apply();write(localStorage,key,layout)}]]);
  $("layoutBtn").onclick=()=>layoutMenu("layoutBtn");$("headerLayout").onclick=()=>layoutMenu("headerLayout");
  $("ribbonToggle").onclick=()=>toggle("ribbon");window.addEventListener("resize",apply);apply();
}

export function mountWorkbench(api){
  const {$,esc,modal,request,toast,state,commit,work,snapshot,tab,setTool,environment}=api;
  setupLayout(api);
  $("dialog").addEventListener("close",()=>{const key=$("modelKey");if(key)key.value=""});
  document.querySelectorAll("[data-command]").forEach(b=>b.onclick=()=>{tab("model");setTool(b.dataset.command)});
  const profileKey="yigocad.profiles.v2",sessionKey="yigocad.connections.v2",choiceKey="yigocad.activeModel.v2";
  let profiles=storage(localStorage,profileKey,{}),sessions=storage(sessionStorage,sessionKey,{});
  const savedKey="yigocad.savedModels.v1";
  let saved=storage(localStorage,savedKey,{});
  let active=storage(localStorage,choiceKey,environment.ai?"environment":"local");
  if(active==="environment"&&!environment.ai||!["local","environment"].includes(active)&&!profiles[active])active="local";
  let catalog;
  const manual=id=>!["local","environment"].includes(id);
  function modelName(){return active==="local"?"本地指令":active==="environment"?environment.model:profiles[active]?.model||"待配置"}
  function activate(id){active=id;write(localStorage,choiceKey,id);$("aiMode").textContent=modelName()+" ▾";state.onlineAI=active!=="local"}
  activate(active);
  const suggested=environment.suggested;
  const available=suggested?{...presets,[suggested.label]:[suggested.protocol,suggested.base]}:presets;
  function settings(openID=active){
    const options=Object.entries(profiles).map(([id,p])=>`<option value="${esc(id)}">${esc(p.label)} · ${esc(p.model)}</option>`).join("");
    modal("模型设置",`<form class="sheet-form" id="providerForm">
      <label class="field">模型配置<select id="profileChoice"><option value="local">本地中文指令</option>${environment.ai?'<option value="environment">服务器环境配置</option>':""}${options}<option value="new">＋ 添加 API 模型</option></select></label>
      <div id="providerFields"><label class="field">服务商<select id="preset">${Object.keys(available).map(n=>`<option>${esc(n)}</option>`).join("")}</select></label>
      <label class="field">配置名称<input id="profileLabel" maxlength="60" placeholder="例如：机械设计助手"></label>
      <label class="field">请求协议<select id="protocol"><option value="openai">OpenAI Chat Completions</option><option value="responses">OpenAI Responses</option><option value="anthropic">Anthropic Messages</option></select></label>
      <label class="field">API 基础地址<input id="baseURL" type="url" maxlength="512"></label>
      <label class="field">模型 ID<input id="modelID" placeholder="服务商提供的准确模型 ID" maxlength="160"></label>
      <label class="field" id="effortField">推理强度<select id="effort"><option value="">服务商默认</option><option>low</option><option>medium</option><option>high</option></select></label>
      <p class="note" id="endpointPreview"></p>
      <label class="field">API Key<input id="modelKey" type="password" autocomplete="off"></label>
      <label class="field">支持图像输入<input id="vision" type="checkbox"></label></div>
      <p class="note" id="profileHelp"></p><p class="error-text" id="profileResult" role="status"></p>
      <div class="dialog-actions"><button type="button" class="btn" id="forgetProfile">移除本机配置</button><button type="button" class="btn" id="saveProfile">保存到本机</button><button class="btn primary" id="connectProfile">使用配置</button></div>
      <p class="note"><a class="rule-link" href="/api/spec" target="_blank" rel="noopener">查看 Agent 建模规范 ↗</a></p></form>`);
    const choice=$("profileChoice"),fields=$("providerFields");
    choice.value=openID;
    function endpointPreview(){
      const protocol=$("protocol").value,base=$("baseURL").value.trim().replace(/\/+$/,"");
      $("effortField").hidden=protocol!=="responses";
      const suffix={openai:"/chat/completions",anthropic:"/messages",responses:"/responses"}[protocol];
      const url=protocol==="responses"&&base.endsWith(suffix)?base:base+suffix;
      $("endpointPreview").textContent=base?"POST "+url+(protocol==="responses"?" · store=false":""):"";
    }
    $("protocol").onchange=endpointPreview;$("baseURL").oninput=endpointPreview;
    function fill(){
      const id=choice.value,entry=profiles[id]||(id==="new"?suggested:null);fields.hidden=!manual(id);$("saveProfile").hidden=fields.hidden;
      $("profileResult").textContent="";$("modelKey").value="";
      $("modelKey").placeholder=saved[id]?"已保存在本机，留空沿用":"输入一次，保存到本机";
      $("forgetProfile").hidden=!profiles[id];
      if(!fields.hidden){
        $("preset").value=entry?.preset||(id==="new"&&suggested?suggested.label:"OpenAI");$("profileLabel").value=entry?.label||"";
        $("modelID").value=entry?.model||"";$("vision").checked=!!entry?.vision;
        $("protocol").value=entry?.protocol||available[$("preset").value][0];$("baseURL").value=entry?.base||available[$("preset").value][1];
      }
      $("effort").value=entry?.effort||"";endpointPreview();
      $("connectProfile").textContent=fields.hidden?"使用配置":sessions[id]&&saved[id]===sessions[id]?"使用此模型":"测试连接并使用";
      $("profileHelp").textContent=fields.hidden?(id==="local"?"使用内置中文指令。":"使用服务端环境变量中配置的模型。"):"连接测试会向该模型发送一条简短请求。标注始终提供几何文本；启用图像输入后会附上标注视图。";
    }
    choice.onchange=fill;fill();
    $("preset").onchange=()=>{
      const name=$("preset").value,p=available[name],defaults=name===suggested?.label?suggested:null;
      $("protocol").value=p[0];$("baseURL").value=p[1];$("modelKey").value="";
      $("modelID").value=defaults?.model||"";$("effort").value=defaults?.effort||"";$("vision").checked=false;endpointPreview();
    };
    function profile(){const model=$("modelID").value.trim(),base=$("baseURL").value.trim();if(!model||!base)throw Error("需要填写模型 ID 和基础地址");
      return {label:$("profileLabel").value.trim()||$("preset").value,preset:$("preset").value,protocol:$("protocol").value,base,model,vision:$("vision").checked,...($("protocol").value==="responses"?{effort:$("effort").value}:{})}}
    function save(id,p){profiles[id]=p;write(localStorage,profileKey,profiles)}
    function storeHandle(id,p,token,tested=false){
      saved[id]=token;write(localStorage,savedKey,saved);
      if(tested)sessions[id]=token;else delete sessions[id];
      write(sessionStorage,sessionKey,sessions);save(id,p);
    }
    $("saveProfile").onclick=async()=>{
      const form=$("providerForm");form.inert=true;
      try{
        const p=profile(),id=choice.value==="new"?crypto.randomUUID():choice.value;
        const result=await request("profiles/save",{...p,key:$("modelKey").value,saved:saved[id]});
        storeHandle(id,p,result.token);settings(id);$("profileResult").textContent="配置已保存到本机。";
      }catch(e){$("profileResult").textContent=e.message}finally{form.inert=false}
    };
    $("forgetProfile").onclick=async()=>{
      const id=choice.value,form=$("providerForm");form.inert=true;
      try{
        if(saved[id])await request("profiles/forget",{saved:saved[id]});
        delete saved[id];delete profiles[id];delete sessions[id];
        write(localStorage,savedKey,saved);write(localStorage,profileKey,profiles);write(sessionStorage,sessionKey,sessions);
        if(active===id)activate("local");settings(active);$("profileResult").textContent="本机配置已移除。";
      }catch(e){$("profileResult").textContent=e.message}finally{form.inert=false}
    };
    $("providerForm").onsubmit=async e=>{
      e.preventDefault();let id=choice.value;
      if(!manual(id)){activate(id);$("dialog").close();return}
      const form=$("providerForm"),feedback=$("profileResult");form.inert=true;
      try{
        const p=profile(),key=$("modelKey").value;
        if(!saved[id]||sessions[id]!==saved[id]||JSON.stringify(profiles[id])!==JSON.stringify(p)||key){
          feedback.textContent="正在请求模型…";const result=await request("connect",{...p,key,persist:true,saved:saved[id]});
          if(id==="new")id=crypto.randomUUID();storeHandle(id,p,result.token,true);
        }
        save(id,p);activate(id);$("dialog").close();toast("已使用 "+p.model);
      }catch(err){feedback.textContent=err.message}finally{form.inert=false}
    };
  }
  $("modelSettings").onclick=()=>settings(active==="local"&&!Object.keys(profiles).length?"new":active);
  $("aiMode").onclick=()=>settings();
  const getCatalog=async()=>catalog??=await request("engineering");
  async function standardParts(){
    const c=await getCatalog();
    modal("标准件库",`<form id="washerForm" class="sheet-form"><label class="field">ISO 7089 平垫圈<select id="washerSize">${Object.keys(c.sizes).map(n=>`<option>${n}</option>`).join("")}</select></label><table class="mini-table"><thead><tr><th>内径</th><th>外径</th><th>厚度</th><th>配套通孔¹</th></tr></thead><tbody id="washerDims"></tbody></table>
    <p class="note">单位 mm。¹ 螺栓中等系列通孔，按 ISO 273 选取。</p>
    <p>底面中心位置 · mm</p><div class="field-group">${["X","Y","Z"].map((v,i)=>`<label>${v}<input id="pos${v}" type="number" step="any" required value="${state.pick?.point?.[i]?.toFixed(2)||0}"></label>`).join("")}</div>
    <p class="note"><a href="${c.washer_source}" target="_blank" rel="noopener">ISO 7089 尺寸表 ↗</a>　<a href="${c.hole_source}" target="_blank" rel="noopener">ISO 273 通孔表 ↗</a></p>
    <div class="dialog-actions"><button class="btn primary">插入装配</button></div></form>`);
    const size=$("washerSize");size.value="M6";size.onchange=()=>{$("washerDims").innerHTML="<tr>"+c.sizes[size.value].map(v=>`<td>${v} mm</td>`).join("")+"</tr>"};size.onchange();
    $("washerForm").onsubmit=async e=>{e.preventDefault();const position=["X","Y","Z"].map(v=>Number($("pos"+v).value));
      if(await work(async()=>{const n=await request("washer",{...snapshot(),size:size.value,position});await commit(n,{model:n.model,fit:true})}))$("dialog").close()};
  }
  $("catalogBtn").onclick=()=>standardParts().catch(e=>toast(e.message));
  async function simulation(){
    const c=await getCatalog();
    const eligible=state.model.instances.filter(i=>i.live&&i.features.filter(f=>f.step<=state.model.stage).length===1&&i.features[0].kind==="box"&&i.features[0].centers?.length===1);
    modal("静力分析 · 矩形悬臂梁",`<form id="beamForm" class="sheet-form"><label class="field">截面来源<select id="beamPart"><option value="">手动定义梁试件</option>${eligible.map(i=>`<option value="${i.key}">${esc(i.name)} · 局部 X 轴</option>`).join("")}</select></label>
    <p class="note">根部固定，端部沿局部 −Z 受集中载荷。采用等截面、均匀线弹性材料与小挠度假设。</p>
    <div class="field-group">${[["length","跨度 X",120],["width","宽度 Y",12],["height","高度 Z",6]].map(([id,name,v])=>`<label>${name} (mm)<input id="beam-${id}" type="number" min="0.0001" step="any" required value="${v}"></label>`).join("")}</div>
    <label class="field">弹性模量 (GPa)<input type="number" id="beam-modulus" min="0.001" step="any" value="200" required></label>
    <label class="field">端部载荷 (N)<input type="number" id="beam-load" min="0.0001" step="any" value="10" required></label>
    <div class="dialog-actions"><button class="btn primary">计算挠度与应力</button></div><div id="beamResult" role="status"></div><p class="note"><a href="${c.beam_source}" target="_blank" rel="noopener">梁理论与载荷工况 · Memorial University ↗</a></p></form>`);
    const part=$("beamPart");part.value=eligible.find(i=>i.key===state.selection)?.key||"";
    const dims=["length","width","height"];part.onchange=()=>{const item=eligible.find(i=>i.key===part.value);dims.forEach((k,j)=>{const el=$("beam-"+k);el.readOnly=!!item;if(item)el.value=item.features[0].values["xyz"[j]]});$("beamResult").replaceChildren()};part.onchange();
    let revision=0;const form=$("beamForm");form.oninput=()=>{revision++;$("beamResult").replaceChildren()};
    form.onsubmit=async e=>{e.preventDefault();const version=++revision,out=$("beamResult");
      const input=Object.fromEntries([...dims,"modulus","load"].map(k=>[k,Number($("beam-"+k).value)]));
      try{const r=await request("simulate",input);if(revision!==version)return;
        const curve=r.points.map(([x,y])=>[18+288*x/input.length,18+45*y/r.displacement].join(",")).join(" ");
        out.innerHTML=`<div class="report"><b>端部挠度 ${Number(r.displacement.toPrecision(5))} mm</b><br>根部最大弯曲应力 ${Number(r.stress.toPrecision(5))} MPa<svg viewBox="0 0 325 78" aria-label="挠度曲线"><path d="M18 8v33m0-23h288" stroke="#8a9eae" fill="none" stroke-dasharray="3 3"/><polyline points="${curve}" stroke="#286ca4" stroke-width="2.5" fill="none"/></svg><small>变形示意，纵向幅度归一化。支反力 ${r.reaction} N。</small>${r.warnings.map(s=>`<p class="note">${esc(s)}</p>`).join("")}</div>`;
      }catch(err){out.textContent=err.message}};
  }
  $("simulationBtn").onclick=()=>simulation().catch(e=>toast(e.message));
  $("interferenceBtn").onclick=()=>work(async()=>{
    const result=await request("interference",snapshot());
    const row=(p,value)=>`<tr><td>${esc(result.names[p.a])} (${esc(p.a)})</td><td>${esc(result.names[p.b])} (${esc(p.b)})</td><td>${esc(value)}</td></tr>`;
    const rows=result.collisions.map(p=>row(p,Number(p.volume_mm3.toPrecision(6))+" mm³"))
      .concat(result.unknown.map(p=>row(p,"未判定 · "+p.error))).join("");
    modal("整机干涉检查",`<p>当前位姿 · ${result.instances} 个实例，${result.pairs} 对组合</p><b>${result.collisions.length} 对体积干涉 · ${result.unknown.length} 对未判定</b>${rows?'<table class="mini-table"><thead><tr><th>实例 A</th><th>实例 B</th><th>相交结果</th></tr></thead><tbody>'+rows+'</tbody></table>':""}<p class="note">仅检查实体体积交叠，阈值 0.000001 mm³。运动全行程需另行检查。</p>`);
  });
  return {modelName,token(){
      if(!manual(active))return active;
      if(saved[active])return saved[active];
      if(!sessions[active])throw Error("请先在模型设置中连接所选模型");
      return sessions[active];
    },expired(){if(manual(active)){delete saved[active];write(localStorage,savedKey,saved);delete sessions[active];write(sessionStorage,sessionKey,sessions)}},
    context(c){
      if(!c.annotation)return c;
      const {image,...annotation}=c.annotation;
      const vision=active==="environment"?environment.vision:profiles[active]?.vision;
      return {...c,annotation,...(vision?{image}:{})};
    }};
}
