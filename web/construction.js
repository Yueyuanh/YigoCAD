// Each NDJSON feature carries the XML node and the verified mesh for the same instance.
export async function* constructionStream(path,body,signal,onExpired){
  const response=await fetch("/api/"+path,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body),signal});
  if(!response.ok){
    if(response.status===401)onExpired?.();
    const error=await response.json().catch(()=>({}));
    throw Error(typeof error.detail==="string"?error.detail:"构建请求失败 · "+response.status);
  }
  const reader=response.body.getReader(),decoder=new TextDecoder();
  let pending="";
  try{
    while(true){
      const {done,value}=await reader.read();
      pending+=decoder.decode(value,{stream:!done});
      let end;
      while((end=pending.indexOf("\n"))!==-1){
        const line=pending.slice(0,end);pending=pending.slice(end+1);
        if(line.trim())yield JSON.parse(line);
      }
      if(done)break;
    }
    if(pending.trim())throw Error("构建数据不完整");
  }finally{await reader.cancel().catch(()=>{});reader.releaseLock()}
}

export function constructionPlayer({live,show,onPhase,onExit}){
  const $=id=>document.getElementById(id);
  const panel=$("constructionPanel"),code=$("constructionCode");
  const frames=[],byKey=new Map();
  let seed,model,total,skipped,stage,cursor=0,timer=null,playing=true,fast=false,closed=false,ack=null,deadline=0;
  let finished=false,resolveExit;
  const exited=new Promise(r=>resolveExit=r);
  const controls=()=>{
    $("constructionPlay").textContent=finished&&cursor===frames.length?"重新播放":playing?"暂停":"继续";
    $("constructionPrev").disabled=cursor===0;
    $("constructionNext").disabled=cursor>=frames.length;
    $("constructionCount").textContent=(skipped+cursor)+" / "+total;
  };
  function display(index){
    const meshes={...seed};
    for(let i=0;i<index;i++)meshes[frames[i].feature.key]=frames[i].mesh;
    cursor=index;
    const item=frames[index-1],feature=item?.feature;
    const current={...model,meshes,stage:feature?.stage??stage,
      instances:model.instances.map(i=>({...i,live:Object.hasOwn(meshes,i.key)}))};
    const description=feature?feature.part+" · "+feature.name:skipped?"从已完成的 "+skipped+" 个特征继续":"初始状态 · 尚未生成实体";
    show(current,feature,item?.previous,index===1&&!skipped);
    $("constructionTitle").textContent=description;
    onPhase(feature?"正在构建特征 "+(skipped+cursor)+"/"+total+" · "+description:description);
    for(let i=0;i<code.children.length;i++){
      code.children[i].hidden=i>=cursor;
      code.children[i].classList.toggle("current",i===cursor-1);
    }
    code.scrollTop=code.scrollHeight;
    if(finished&&cursor===frames.length)playing=false;
    controls();
    if(cursor===frames.length&&ack){const resolve=ack;ack=null;resolve()}
  }
  function advance(){
    clearTimeout(timer);timer=null;
    if(closed||!playing||cursor>=frames.length)return;
    const wait=fast?0:Math.max(0,deadline-performance.now());
    timer=setTimeout(()=>{
      display(cursor+1);
      deadline=performance.now()+Number($("constructionSpeed").value);
      advance();
    },wait);
  }
  function pause(){playing=false;clearTimeout(timer);timer=null;controls()}
  function dispose(){
    if(closed)return;
    closed=true;clearTimeout(timer);if(ack){ack();ack=null}
    panel.hidden=true;document.querySelector(".center").classList.remove("constructing");resolveExit();
  }
  $("constructionPrev").onclick=()=>{pause();if(cursor)display(cursor-1)};
  $("constructionNext").onclick=()=>{pause();if(cursor<frames.length)display(cursor+1)};
  $("constructionPlay").onclick=()=>{if(playing)pause();else{playing=true;deadline=0;controls();advance()}};
  $("constructionSpeed").onchange=()=>{deadline=0;advance()};
  $("constructionExit").textContent=live?"直接完成":"返回建模";
  $("constructionExit").onclick=()=>{if(live){fast=true;playing=true;deadline=0;controls();advance()}else{dispose();onExit()}};
  return {
    exited,dispose,
    begin(event){
      clearTimeout(timer);frames.length=0;byKey.clear();code.replaceChildren();
      seed=event.meshes;model=event.model;total=event.total;skipped=event.skipped;stage=event.stage;
      playing=true;deadline=0;panel.hidden=false;document.querySelector(".center").classList.add("constructing");display(0);
    },
    async feature(event){
      const key=event.feature.key;
      event.previous=byKey.get(key)??seed[key];byKey.set(key,event.mesh);
      frames.push(event);
      const row=document.createElement("div"),number=document.createElement("span"),node=document.createElement("code");
      row.className="xml-event";row.hidden=true;number.textContent=String(event.index).padStart(2,"0");
      node.textContent=event.feature.xml;row.append(number,node);code.append(row);
      await new Promise(resolve=>{ack=resolve;controls();advance()});
    },
    finalModel(){
      const meshes={...seed,...Object.fromEntries(byKey)};
      return {...model,meshes};
    },
    complete(){
      finished=true;playing=false;controls();
      $("constructionTitle").textContent="构建完成 · "+model.name;
      if(!live){
        $("constructionPlay").textContent="重新播放";
        $("constructionPlay").onclick=()=>{
          if(cursor===frames.length)display(0);
          playing=!playing;controls();if(playing){deadline=0;advance()}else pause();
        };
      }
    }
  };
}
