import re
import xml.etree.ElementTree as ET

from .model import xml
from .interference import check_interference, summary


def assistant(source, files, message, context, model):
    if re.fullmatch(r"(?:请|帮我)?(?:检查|检测|运行|做)?(?:一下)?(?:整机|装配体?|模型)?(?:干涉|碰撞)(?:检查|检测)?[。！!？?]?",message.strip()):
        return source,summary(check_interference(source,files)),files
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
    if not changes and (selected or context.get("annotation")) and context.get("parameter") and (not context.get("annotation") or any(p.get("part") for p in context["annotation"].get("points",[]))):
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

