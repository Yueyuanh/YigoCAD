export function mountAgentPanel({$,esc,ico,icons,state,disk,modal,clearAnnotation,saveLocal,getWorkbench,snapshot,work,status,runConstruction,commit}){
  function activityHistory(rows){
    if(!Array.isArray(rows)||!rows.length)return "";
    const items=rows.map(r=>`<li><time>${esc(r.seconds)} s</time><span><b>${esc(r.title)}</b>${r.detail?`<small>${esc(r.detail)}</small>`:""}</span></li>`).join("");
    return `<details class="agent-log"><summary>执行记录 · ${rows.length} 项</summary><ol>${items}</ol></details>`;
  }
  function renderChat(){
    $("messages").innerHTML=state.messages.map(m=>`<article class="msg ${m.role==="user"?"user":"assistant"}"><div class="msg-head"><span class="${m.role==="user"?"user":"bot"}-symbol">${ico(m.role==="user"?"user-round":"sparkles")}</span>${m.role==="user"?"你":"意构助手"}<small>${esc(m.label||"")}</small></div><div class="bubble">${esc(m.text)}</div>${m.features?`<div class="build-card"><div class="card-title">${ico("circle-check")}<b>装配构建完成</b></div>${m.features.map(f=>`<div class="checkrow">${ico("check")}${esc(f)}</div>`).join("")}<div class="card-foot"><span>${esc(m.id)}.xml</span><span>${esc(m.count)} 个实例</span></div></div>`:""}${activityHistory(m.activity)}</article>`).join("");icons();$("chat").scrollTop=$("chat").scrollHeight;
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
    function finish(){
      clearInterval(timer);$("pendingIdle").hidden=true;
      $("chatPending").hidden=true;
      send.disabled=false;
      $("chatReset").disabled=false;
    }
    return {add,rows,finish,phase(text){$("pendingPhase").textContent=text},retry(message){add("retry","方案需要修正",message);attempt++}};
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
    const bench=getWorkbench();
    if(!message||state.busy||!bench||!state.model)return;
    if(sketches&&!state.onlineAI)throw Error("请先通过模型设置连接 API 模型。");
    const context={selection:state.selection,hit:state.pick,parameter:state.parameter,annotation:state.annotation,history:state.messages.slice(-8).map(m=>({role:m.role,text:m.text}))};
    state.messages.push({role:"user",text:message,label:sketches?sketches.sketches.map(s=>s.name).join("、"):state.annotation?"附视图标注":""});renderChat();if(!sketches)$("prompt").value="";
    saveLocal();
    const model=bench.modelName();
    const trace=showChatActivity(model,state.onlineAI?"正在提交模型请求…":"正在解析本地指令…");
    try{
      await work(async()=>{
        status("正在生成建模计划");
        const next=await runConstruction({...snapshot(),message,context:{...bench.context(context),...sketches},provider:bench.token()},true,"plan/live",trace);
        if(next.model)await commit({xml:next.xml,files:next.files},{model:next.model,persist:false});
        trace.add("complete",next.model?"已提交工程修改":"已完成回复");
        state.messages.push({role:"assistant",text:next.message,label:model,activity:trace.rows});
      },err=>{
        if(!sketches&&!$("prompt").value)$("prompt").value=message;
        trace.add("error","执行失败",err.message);
        state.messages.push({role:"assistant",text:"处理失败："+err.message,label:model,activity:trace.rows});
      });
    }finally{
      trace.finish();renderChat();await saveLocal();
    }
  };
  return {renderChat,demoChat,sendMessage};
}
