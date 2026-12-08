import json
import os
import re
import urllib.request
import xml.etree.ElementTree as ET

from .model import xml

PROMPT = """你是意构 CAD 建模助手。输出 JSON 对象，包含 message（中文简述）与 xml（修改后的完整主工程 XML）。
XML 是毫米制 project，包含 parameters/param(id,name,value)，stages/step(name,icon)，parts/part(id,name,color,dims)，assembly。
变量名称为 ASCII，支持 +-*/ 与括号。box(x,y,z), cyl(r,h,axis), ring(ro,ri,h,axis), bevel(width,edges), arch(radius,foot,base,center,depth)。
特征带 step(从1开始),name,op(add/cut/intersect)，原点居中，cx,cy,cz 平移，positions 为分号隔开的 xyz 三元组。
任意闭合多边形草图可使用 extrude(points="x,y;x,y;x,y",depth="厚度变量",plane="xy")。plane 可取 xy/xz/yz。
装配支持嵌套 group 和 instance(ref)，可用 x,y,z,rx,ry,rz,joint(fixed/slider/revolute),axis,travel。尺寸应使用变量。
保留用户未涉及的零件、装配、变量和步骤。引用文件为只读，可调整主文档。视口标注提供标准化屏幕坐标、投影相机和命中点。
遇到歧义时询问并返回原 XML。仅返回数据，禁止脚本。"""


def remote(source, files, message, context):
    endpoint = os.getenv("YIGO_AI_BASE_URL","https://api.openai.com/v1").rstrip("/") + "/chat/completions"
    payload = {"model": os.environ["YIGO_AI_MODEL"], "messages":[{"role":"system","content":PROMPT},
               {"role":"user","content":json.dumps(dict(xml=source,files=files,instruction=message,context=context),ensure_ascii=False)}]}
    req = urllib.request.Request(endpoint, data=json.dumps(payload).encode(), headers={
        "Content-Type":"application/json", "Authorization":"Bearer "+os.environ["YIGO_AI_KEY"]})
    with urllib.request.urlopen(req, timeout=75) as response:
        answer = json.load(response)["choices"][0]["message"]["content"]
    answer = re.sub(r"^\s*```(?:json)?\s*|\s*```\s*$", "", answer)
    data = json.loads(answer)
    return data["xml"], data["message"],files


def enabled():
    return bool(os.getenv("YIGO_AI_KEY") and os.getenv("YIGO_AI_MODEL"))


def assistant(source, files, message, context, model):
    if enabled():
        return remote(source,files,message,context)
    root = xml(source)
    files = files.copy()
    docs = [root]+[xml(v) for v in files.values()]
    selected = next((i for i in model["instances"] if i["key"]==context.get("selection")), None)
    numeric = r"(-?\d+(?:\.\d+)?)"
    changes = []
    for doc in docs:
        for p in doc.findall("parameters/param"):
            names = re.escape(p.get("name",p.get("id"))) + "|(?<![A-Za-z])"+re.escape(p.get("id"))+"(?![A-Za-z])"
            match = re.search("(?:"+names+")\\s*(?:调整|设置|增加|加长|改|设|调|扩大|增大)?(?:为|到|至|成|=)?\\s*"+numeric,message,re.I)
            if match:
                p.set("value",match[1])
                changes.append(p.get("name")+" "+match[1]+" mm")
    if not changes and (context.get("annotation") or selected) and context.get("parameter"):
        m = re.fullmatch(r"(?:把|将)?(?:这里|这个|该尺寸|标注处|尺寸)?\s*(?:改|调|设)(?:成|为|至|到)?\s*"+numeric+r"\s*(?:mm|毫米)?[。！]?",message,re.I)
        if m:
            for doc in docs:
                for p in doc.findall("parameters/param"):
                    if p.get("id")==context["parameter"]:
                        p.set("value",m[1])
                        changes.append(p.get("name")+" "+m[1]+" mm")
    if changes:
        files.update({name:ET.tostring(d,encoding="unicode") for name,d in zip(files,docs[1:])})
        return ET.tostring(root,encoding="unicode"),"已更新"+"、".join(changes)+"，并重建相关特征。",files
    copy = re.fullmatch(r"(?:添加|装配|复用)\s*(.+?)\s*(?:的)?实例\s*(?:到|至)\s*[（(]\s*"+numeric+r"\s*[,，]\s*"+numeric+r"\s*[,，]\s*"+numeric+r"\s*[)）]",message)
    if copy:
        part = next((i for i in model["instances"] if i["name"]==copy[1] or i["ref"]==copy[1]),None)
        if part:
            ET.SubElement(root.find("stages"),"step",name="装配关联实例",icon="boxes")
            ET.SubElement(root.find("assembly"),"instance",ref=part["ref"],x=copy[2],y=copy[3],z=copy[4],name=part["name"]+"副本",step=str(len(root.find("stages"))))
            return ET.tostring(root,encoding="unicode"),"已添加关联实例，共用原零件的特征与驱动参数。",files
    if selected and ("旋转" in message or "滑动" in message):
        match = re.search(r"(旋转|滑动)\s*"+numeric,message)
        if match and selected["joint"]=={"旋转":"revolute","滑动":"slider"}[match[1]]:
            inst=root.find("assembly")
            for i in selected["path"]:
                inst=inst[i]
            inst.set("travel",match[2])
            return ET.tostring(root,encoding="unicode"),"已更新所选实例的配合位置。",files
    box = re.search(numeric+r"\s*[×xX*]\s*"+numeric+r"\s*[×xX*]\s*"+numeric,message)
    cyl = re.search(r"直径\s*"+numeric+r"\s*(?:mm|毫米)?\s*[，,、]?\s*高(?:度)?\s*"+numeric,message)
    if ("方块" in message or "长方体" in message or "底板" in message) and box:
        kind, label, keys, values = "box","长方体",["x","y","z"],box.groups()
    elif "圆柱" in message and cyl:
        kind, label, keys, values = "cyl","圆柱",["r","h"],[str(float(cyl[1])/2),cyl[2]]
    else:
        return source,"本地指令支持“底座长度改为 140”“添加 40×20×8 的长方体”或“添加直径 20 高 30 的圆柱”。选好尺寸后也可以说“这里改为 32”。",files
    index=len(root.findall("parts/part"))+1
    key="part"+str(index)
    while any(p.get("id")==key for doc in docs for p in doc.findall("parts/part")):
        index+=1
        key="part"+str(index)
    label+=str(index)
    ET.SubElement(root.find("stages"),"step",name="添加"+label,icon="box")
    ids=[key+"_"+a for a in keys]
    for a,k,v in zip(keys,ids,values):
        ET.SubElement(root.find("parameters"),"param",id=k,name=label+{"x":"长度","y":"宽度","z":"厚度","r":"半径","h":"高度"}[a],value=v)
    part=ET.SubElement(root.find("parts"),"part",id=key,name=label,color="#6ea19a",dims=" ".join(ids))
    ET.SubElement(part,kind,name=label+"成形",step=str(len(root.find("stages"))),**dict(zip(keys,ids)))
    ET.SubElement(root.find("assembly"),"instance",ref=key,x=str((index-1)*15),z=ids[-1]+"/2")
    return ET.tostring(root,encoding="unicode"),"已在装配中添加"+label+"，对应尺寸已写入参数表。",files

