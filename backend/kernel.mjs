import {loadSculta} from "sculta-3d";

let input = "";
for await (const chunk of process.stdin) input += chunk;
try {
  const {code, format, part} = JSON.parse(input);
  const session = (await loadSculta()).createSession();
  const result = session.eval(code, {strict:true, unit:"mm"});
  if (!result.ok) throw Error(result.text || result.diff);
  if (format === "interference") {
    const parts=Object.keys(result.parts).filter(k=>/^p\d+$/.test(k)).map(key=>({key,...session.invariants(key)}));
    const collisions=[],unknown=[];
    let candidates=0;
    for(let i=0;i<parts.length;i++) for(const b of parts.slice(i+1)){
      const a=parts[i];
      if(a.bbox_min.some((min,k)=>Math.min(a.bbox_max[k],b.bbox_max[k])<=Math.max(min,b.bbox_min[k])))continue;
      candidates++;
      const pair={a:a.key,b:b.key};
      try{
        const cut=session.eval(`probe = ${a.key} | intersect(${b.key})`,{strict:true,unit:"mm"});
        if(!cut.ok)throw Error(cut.text);
        const inv=session.invariants("probe");
        if(!inv.watertight||!Number.isFinite(inv.volume))throw Error("相交结果未形成可测闭合实体");
        if(inv.volume>0.000001)collisions.push({...pair,volume_mm3:inv.volume});
      }catch(e){
        if(!String(e.message).includes("empty result: no geometry is left"))unknown.push({...pair,error:String(e.message).slice(0,180)});
      }
    }
    process.stdout.write(JSON.stringify({instances:parts.length,pairs:parts.length*(parts.length-1)/2,candidates,collisions,unknown,volume_threshold_mm3:0.000001}));
  } else if (format === "mesh") {
    const meshes = {};
    for (const key of Object.keys(result.parts)) {
      const inv = session.invariants(key);
      if (!inv.watertight || inv.non_manifold_edges) throw Error("实体未闭合: " + key);
      meshes[key] = {obj:new TextDecoder().decode(session.exportBytes("obj",{part:key})), size:inv.size, volume:inv.volume};
    }
    process.stdout.write(JSON.stringify(meshes));
  } else {
    process.stdout.write(part ? session.exportBytes(format,{part}) : session.exportSceneBytes(format));
  }
  session.free();
} catch (err) {
  process.stderr.write(String(err.message));
  process.exitCode = 1;
}
