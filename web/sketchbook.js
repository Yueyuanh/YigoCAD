export function sketchbook({$,send,onChange}){
  const canvas=$("freeSketch"),ctx=canvas.getContext("2d");
  const sheets=[];
  let active,stroke;
  function changed(){onChange({sheets,prompt:$("sketchPrompt").value});}
  function load(draft){
    sheets.splice(0,sheets.length,...(draft?.sheets||[]));
    $("sketchPrompt").value=draft?.prompt||"";
    $("sketchStatus").textContent="";
    if(sheets.length){active=sheets[0];refresh()}else add();
  }
  function paint(g,sheet){
    g.fillStyle="#fff";g.fillRect(0,0,800,500);
    g.strokeStyle="#173956";g.lineWidth=3;g.lineCap="round";g.lineJoin="round";
    for(const points of sheet.strokes){
      g.beginPath();g.moveTo(...points[0]);g.lineTo(points[0][0]+.01,points[0][1]);
      points.slice(1).forEach(p=>g.lineTo(...p));g.stroke();
    }
  }
  function refresh(){
    $("sketchList").replaceChildren(...sheets.map(s=>new Option(s.name)));
    $("sketchList").selectedIndex=sheets.indexOf(active);
    $("sketchName").value=active.name;paint(ctx,active);
    $("sketchAdd").disabled=sheets.length>=8;
  }
  function add(){
    active={name:"草图 "+(sheets.length+1),strokes:[]};sheets.push(active);refresh();
  }
  $("sketchAdd").onclick=()=>{add();changed()};
  $("sketchList").onchange=e=>{active=sheets[e.target.selectedIndex];refresh()};
  $("sketchName").onchange=e=>{active.name=e.target.value.trim();refresh();changed()};
  $("sketchUndo").onclick=()=>{active.strokes.pop();paint(ctx,active);changed()};
  $("sketchDelete").onclick=()=>{sheets.splice(sheets.indexOf(active),1);if(!sheets.length)add();else{active=sheets[0];refresh()}changed()};
  $("sketchPrompt").onchange=changed;
  function point(e){
    const box=canvas.getBoundingClientRect();
    return [Math.round((e.clientX-box.left)*800/box.width),Math.round((e.clientY-box.top)*500/box.height)];
  }
  canvas.onpointerdown=e=>{
    if(stroke||e.button!==0)return;
    canvas.setPointerCapture(e.pointerId);stroke=[point(e)];active.strokes.push(stroke);paint(ctx,active);
  };
  canvas.onpointermove=e=>{if(stroke&&canvas.hasPointerCapture(e.pointerId)){stroke.push(point(e));paint(ctx,active)}};
  canvas.onlostpointercapture=()=>{if(stroke){stroke=null;changed()}};
  $("sketchForm").onsubmit=async e=>{
    e.preventDefault();
    const status=$("sketchStatus"),prompt=$("sketchPrompt").value.trim();
    if(!prompt||sheets.some(s=>!s.name||!s.strokes.length)){
      status.textContent="请为每张草图填写名称并画上笔迹，再填写建模提示词。";return;
    }
    $("sketchForm").inert=true;
    try{
      const board=document.createElement("canvas");
      board.width=1000;board.height=Math.ceil(sheets.length/2)*342;
      const g=board.getContext("2d");g.fillStyle="#edf3f8";g.fillRect(0,0,board.width,board.height);
      sheets.forEach((sheet,i)=>{
        const x=(i%2)*500+10,y=Math.floor(i/2)*342;
        g.fillStyle="#173956";g.font="17px sans-serif";g.fillText((i+1)+". "+sheet.name,x,y+24,480);
        g.save();g.translate(x,y+34);g.scale(.6,.6);paint(g,sheet);g.restore();
      });
      const sketches=sheets.map(({name,strokes})=>({name,strokes:strokes.map(points=>points.filter((_,i)=>i%Math.ceil(points.length/80)===0||i===points.length-1))}));
      await send(prompt,{sketches,image:board.toDataURL("image/jpeg",.85)});
    }catch(err){status.textContent=err.message}
    finally{$("sketchForm").inert=false}
  };
  add();
  return {load};
}
