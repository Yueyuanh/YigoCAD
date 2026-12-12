export function mountProjectPanel({$,esc,state,disk,btnMenu,modal,toast,request,snapshot,selectedIsolated,work,getView,getExample,commit,renderChat,demoChat,saveLocal,tab,doc,sketches}){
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
      sketches.load(disk.current.sketchbook);
      state.undo=[];state.redo=[];state.selection=null;state.isolated=null;getView().isolate(null);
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
  $("files").onclick=()=>btnMenu("files",[["file-plus-2","新建空白工程",()=>replaceProject({xml:'<project id="YIGO-001" name="未命名工程" unit="mm"><parameters/><stages><step name="工程原点" icon="axis-3d"/></stages><parts/><assembly/></project>',files:{}})],["history","本机工程",recentProjects],["folder-open","打开 XML / 工程包",()=>$("importFile").click()],["save","保存工程到磁盘",()=>savedLocation(true)],["download","下载工程包（含对话）",downloadProject],["move-3d","打开滑台联动示例",async()=>replaceProject(await request("slide"))],["component","打开轴承示例",()=>replaceProject({xml:getExample().xml,files:{}},true)]]);
  $("importFile").onchange=async e=>{try{const files=[...e.target.files];if(!files.length)return;
    if(files.length===1&&files[0].name.endsWith(".json")){const next=JSON.parse(await files[0].text());await replaceProject(next);return}
    const entries=await Promise.all(files.map(async f=>[f.name,await f.text()]));const refs=new Set(entries.flatMap(([,s])=>[...doc(s).querySelectorAll("include")].map(n=>n.getAttribute("href"))));
    const main=entries.filter(([name,s])=>!refs.has(name)&&doc(s).documentElement.tagName==="project");if(main.length!==1)throw Error("请选择一个主工程及其引用的 XML 文件");
    await replaceProject({xml:main[0][1],files:Object.fromEntries(entries.filter(e=>e!==main[0]))});
  }catch(err){toast(err.message)}finally{e.target.value=""}};
}
