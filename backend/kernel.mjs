import {loadSculta} from "sculta-3d";

let input = "";
for await (const chunk of process.stdin) input += chunk;
try {
  const {code, format, part} = JSON.parse(input);
  const session = (await loadSculta()).createSession();
  const result = session.eval(code, {strict:true, unit:"mm"});
  if (!result.ok) throw Error(result.text || result.diff);
  if (format === "mesh") {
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
