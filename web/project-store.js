export function projectStore({request, snapshot, state, saved}) {
  let record, queue=Promise.resolve(), dirty=false, sequence=0;
  const selectionKey="yigocad.openProject";
  const newChat=messages=>({id:crypto.randomUUID(),messages});
  function attach(data, fromDisk=false) {
    const threads=data.threads?.length?structuredClone(data.threads):[newChat(data.messages||[])];
    if(threads.some(t=>!Array.isArray(t.messages)||!t.id))throw Error("工程包的对话格式无效");
    const active=threads.find(t=>t.id===data.activeChat)||threads[0];
    record={id:fromDisk?data.id:crypto.randomUUID(),revision:fromDisk?data.revision:0,path:fromDisk?data.path:"",
      threads,activeChat:active.id};
    state.messages=active.messages;
    dirty=!fromDisk;
    if(fromDisk)success();
  }
  function success() {
    saved.textContent="已写入磁盘";
    saved.title=record.path;
    try{localStorage.setItem(selectionKey,record.id)}catch{}
  }
  function bundle() {
    return {...snapshot(),name:state.model.name,threads:record.threads,activeChat:record.activeChat};
  }
  function write() {
    if(!record)return Promise.resolve(false);
    const target=record, version=++sequence, data=structuredClone(bundle());
    dirty=true;saved.textContent="正在写入…";
    queue=queue.then(async()=>{
      try{
        const info=await request("projects",{...data,id:target.id,revision:target.revision});
        target.revision=info.revision;target.path=info.path;
        if(record===target&&version===sequence){dirty=false;success()}
        return true;
      }catch(err){
        if(record===target&&version===sequence){saved.textContent="未写入磁盘";saved.title=err.message}
        return false;
      }
    });
    return queue;
  }
  async function flush() {
    await queue;
    if(dirty&&!await write())throw Error(saved.title);
  }
  async function initial(legacyKey){
    const {items}=await request("projects");
    let selected,legacy;
    try{
      selected=localStorage.getItem(selectionKey);
      if(!selected)legacy=JSON.parse(localStorage.getItem(legacyKey));
    }catch{}
    if(legacy?.xml)return {data:legacy,fromDisk:false};
    const recent=items.find(p=>p.id===selected)||items[0];
    if(recent)return {data:await request("projects/"+recent.id),fromDisk:true};
    return {};
  }
  function switchChat(id) {
    const chat=record.threads.find(t=>t.id===id);
    record.activeChat=chat.id;state.messages=chat.messages;
  }
  function startChat() {
    const chat=newChat([]);record.threads.unshift(chat);switchChat(chat.id);
  }
  window.addEventListener("beforeunload",event=>{if(dirty){event.preventDefault();event.returnValue=""}});
  return {attach,initial,bundle,write,flush,startChat,switchChat,get current(){return record}};
}
