import {constructionPlayer,constructionStream} from "./construction.js";

export function mountBuildPreview({$,state,status,tree,parameters,timeline,getView,onExpired,refresh,tab,setTool}){
  let stopPreview=null;
  async function runConstruction(body,live,path=live?"plan/live":"construction",trace){
    const view=getView();
    const original=state.model,oldOpen=state.partOpen,oldTool=state.tool;
    const controller=new AbortController();
    const panels=document.querySelectorAll(".workspace>.left,.tabs,.history,.compose-area,.top,.ribbon,#chatReset");
    let player=null,locked=false;
    function phase(text){
      status(text);
      trace?.phase(text);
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
        if(path==="plan/live")trace?.add("feature-"+feature.key+"-"+feature.ordinal,feature.name,
          feature.part+" · 已重建，网格已送入视口");
      }
      $("viewName").textContent=model.name;
      $("footerInfo").textContent=Object.keys(model.meshes).length+" 个可见实例 · 单位 mm";
      view.show(model,fit,{key:feature?.key,previous});
    }
    try{
      for await(const event of constructionStream(path,body,controller.signal,onExpired)){
        if(controller.signal.aborted)break;
        if(event.type==="error")throw Error(event.message);
        if(event.type==="activity"){
          trace?.add(event.key,event.title,event.detail);
          phase(event.title);
        }else if(event.type==="retry"){
          trace?.retry(event.message);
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
  return {runConstruction, get active(){return !!stopPreview},exit(){stopPreview?.()}};
}
