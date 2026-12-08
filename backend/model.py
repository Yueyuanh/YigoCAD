"""Compile the YigoCAD XML feature tree into a numeric Sculta program."""
import ast
import math
import operator
import re
import xml.etree.ElementTree as ET

IDENT = re.compile(r"[A-Za-z][A-Za-z0-9_]{0,47}\Z")
OPS = {ast.Add: operator.add, ast.Sub: operator.sub, ast.Mult: operator.mul, ast.Div: operator.truediv}


def number(expr, lookup):
    def walk(node):
        if isinstance(node, ast.Constant) and type(node.value) in (int, float):
            value = float(node.value)
        elif isinstance(node, ast.Name):
            value = lookup(node.id)
        elif isinstance(node, ast.BinOp) and type(node.op) in OPS:
            value = OPS[type(node.op)](walk(node.left), walk(node.right))
        elif isinstance(node, ast.UnaryOp) and isinstance(node.op, (ast.USub, ast.UAdd)):
            value = (-1 if isinstance(node.op, ast.USub) else 1) * walk(node.operand)
        else:
            raise ValueError("尺寸表达式仅支持变量、括号和四则运算")
        if not math.isfinite(value) or abs(value) > 100000:
            raise ValueError("尺寸超出范围")
        return value
    if len(expr) > 160:
        raise ValueError("尺寸表达式过长")
    return walk(ast.parse(expr, mode="eval").body)


def xml(text):
    if len(text) > 180000 or "<!" in text:
        raise ValueError("XML 超出限制或含有不支持的声明")
    root = ET.fromstring(text)
    if len(list(root.iter())) > 1500:
        raise ValueError("工程元素过多")
    return root


def resolve(source, files):
    root = xml(source)
    if root.tag != "project" or root.get("unit", "mm") != "mm":
        raise ValueError("需要毫米制 project 文档")
    sections = ("parameters", "parts", "stages", "assembly")
    for tag in sections:
        if root.find(tag) is None:
            ET.SubElement(root, tag)
    loaded = set()
    def include(doc, seen):
        for link in doc.findall("include"):
            name = link.get("href", "")
            if name in seen or name not in files:
                raise ValueError("缺少引用文件或循环引用: " + name)
            if name in loaded:
                continue
            lib = xml(files[name])
            include(lib, seen | {name})
            loaded.add(name)
            for section in ("parameters", "parts"):
                root.find(section).extend(lib.findall(section + "/*"))
    include(root, set())
    return root


def indexed(nodes):
    items = {}
    for node in nodes:
        key = node.get("id", "")
        if not IDENT.fullmatch(key) or key in items:
            raise ValueError("标识符重复或无效: " + key)
        items[key] = node
    return items


def compile_model(source, files, stage=None, trace=None):
    root = resolve(source, files)
    params = indexed(root.findall("parameters/param"))
    parts = indexed(root.findall("parts/part"))
    resolved, active = {}, set()

    def lookup(key):
        if key in resolved:
            return resolved[key]
        if key in active or key not in params:
            raise ValueError("变量循环或未定义: " + key)
        active.add(key)
        resolved[key] = number(params[key].attrib["value"], lookup)
        active.remove(key)
        return resolved[key]

    for key in params:
        lookup(key)
    steps = [dict(n.attrib) for n in root.findall("stages/step")]
    if not 1 <= len(steps) <= 64:
        raise ValueError("工程需要 1–64 个建模步骤")
    limit = len(steps) if stage is None else stage
    if not 0 <= limit <= len(steps):
        raise ValueError("历史位置无效")
    def val(n, key, default="0"):
        return number(n.get(key, default), lookup)
    def vec(values):
        return "(" + ",".join(format(v, ".10g") for v in values) + ")"
    def axis(n):
        a = n.get("axis", "z")
        if a not in ("x","y","z"):
            raise ValueError("无效轴向")
        return a

    code, instances = [], []
    def build(inst, transforms, groups, path, start):
        ref = inst.attrib["ref"]
        part = parts[ref]
        key = "p" + str(len(instances))
        if len(instances) >= 120:
            raise ValueError("装配实例过多")
        dims = part.get("dims","").split()
        if any(k not in params for k in dims):
            raise ValueError("零件引用了未定义尺寸")
        features, live = [], False
        offsets=[]
        for f in part:
            if trace is not None:
                offsets.append(len(code))
            s = int(f.get("step","1"))
            if not 1 <= s <= len(steps):
                raise ValueError("特征步骤无效")
            feature = {"name":f.get("name", f.tag),"step":s,"kind":f.tag,"attrs":dict(f.attrib)}
            features.append(feature)
            if max(s,start) > limit:
                continue
            op = f.get("op", "add")
            if op not in ("cut", "add", "intersect"):
                raise ValueError("不支持的布尔运算")
            if f.tag == "bevel":
                edges = f.get("edges","vertical")
                if not live or edges not in ("vertical","all","top_rim","bottom_rim"):
                    raise ValueError("倒角边集无效")
                code.append(f"{key} = {key} | bevel({edges},{val(f,'width')},segs=4)")
                continue
            numeric_keys = ("x","y","z","r","h","ro","ri","radius","foot","base","center","depth")
            feature["values"] = {k:val(f,k) for k in numeric_keys if k in f.attrib}
            positive={"box":"x y z","cyl":"r h","ring":"ri ro h","arch":"radius foot depth","extrude":"depth"}
            if any(val(f,k)<=0 for k in positive.get(f.tag,"").split()):
                raise ValueError("实体尺寸必须为正: "+feature["name"])
            if f.tag=="ring" and val(f,"ri")>=val(f,"ro"):
                raise ValueError("内半径必须小于外半径")
            if f.tag == "box":
                expr = "box" + vec(val(f,k) for k in "xyz")
            elif f.tag == "cyl":
                expr = f"cyl({val(f,'r')},{val(f,'h')},segs=80,axis={axis(f)})"
            elif f.tag == "ring":
                expr = f"pipe({val(f,'ro')},{val(f,'ri')},{val(f,'h')},segs=96)"
                if axis(f) == "y":
                    expr += " | rot(90,0,0)"
                elif axis(f) == "x":
                    expr += " | rot(0,90,0)"
            elif f.tag == "extrude":
                points = [[number(a,lookup) for a in point.split(",")] for point in f.attrib["points"].split(";")]
                if not 3 <= len(points) <= 256 or any(len(p)!=2 for p in points):
                    raise ValueError("草图需要 3–256 个二维轮廓点")
                depth = val(f,"depth")
                expr = "extrude2d(["+",".join(vec(p) for p in points)+f"],{-depth/2},{depth/2})"
                plane = f.get("plane","xy")
                if plane not in ("xy","xz","yz"):
                    raise ValueError("草图平面无效")
                expr += {"xy":"","xz":" | rot(90,0,0)","yz":" | rot(90,0,90)"}[plane]
            elif f.tag == "arch":
                r, foot, bottom, center, depth = [val(f,k) for k in ("radius","foot","base","center","depth")]
                shoulder = center - r * .29
                pts = [(-foot,bottom),(foot,bottom),(foot,bottom+2),(r,shoulder),(r,center)]
                pts.extend((r*math.cos(i*math.pi/64),center+r*math.sin(i*math.pi/64)) for i in range(1,65))
                pts.extend([(-r,shoulder),(-foot,bottom+2)])
                expr = "extrude2d([" + ",".join(vec(p) for p in pts) + f"],{-depth/2},{depth/2}) | rot(90,0,0)"
            else:
                raise ValueError("未知特征: " + f.tag)
            centers = [[val(f,"c"+k) for k in "xyz"]]
            if "positions" in f.attrib:
                centers = [[number(a,lookup) for a in p.split(",")] for p in f.attrib["positions"].split(";")]
            if len(centers)>64 or any(len(p)!=3 for p in centers):
                raise ValueError("阵列坐标无效")
            feature["centers"] = centers
            for p in centers:
                primitive = expr + " | move" + vec(p)
                if not live:
                    if op != "add":
                        raise ValueError("首个特征必须是实体")
                    code.append(f"{key} = " + primitive)
                else:
                    code.extend(["_tool = " + primitive, f"{key} = {key} | {op}(_tool)"])
                live = True
        end=len(code)
        if live:
            for rotation, location in reversed(transforms):
                code.append(f"{key} = {key} | rot"+vec(rotation)+" | move"+vec(location))
        if trace is not None:
            cuts=offsets+[end]
            earlier=[]
            for index,f in enumerate(part):
                step=int(f.get("step","1"))
                chunk=(index,code[cuts[index]:cuts[index+1]])
                if step<start:
                    earlier.append(chunk)
                else:
                    trace.append(dict(key=key,stage=step,name=f.get("name",f.tag),kind=f.get("op",f.tag),
                                      xml=ET.tostring(f,encoding="unicode").strip(),chunks=[chunk],pose=code[end:],
                                      order=(len(instances),index),part=inst.get("name",part.get("name",ref)),ref=ref))
            if earlier:
                trace.append(dict(key=key,stage=start,name="装入"+inst.get("name",part.get("name",ref)),kind="instance",
                                  xml=ET.tostring(inst,encoding="unicode").strip(),chunks=earlier,pose=code[end:],
                                  order=(len(instances),-1),part=inst.get("name",part.get("name",ref)),ref=ref))
        instances.append({"key":key,"ref":ref,"path":path,"name":inst.get("name",part.get("name",ref)),"groups":groups,
                          "color":part.get("color","#62a29b"),"dims":dims,"features":features,"live":live,
                          "transforms":transforms,"joint":inst.get("joint","fixed"),"axis":axis(inst),"travel":val(inst,"travel")})

    def traverse(group, transforms, groups, path, start=1):
        for i, inst in enumerate(group):
            location = [val(inst,k) for k in "xyz"]
            rotation = [val(inst,"r"+k) for k in "xyz"]
            joint = inst.get("joint","fixed")
            if joint not in ("fixed","slider","revolute"):
                raise ValueError("不支持的配合类型")
            if joint != "fixed":
                (location if joint=="slider" else rotation)["xyz".index(axis(inst))] += val(inst,"travel")
            ops = transforms + [(rotation,location)]
            dest = path+[i]
            starts_at=max(start,int(inst.get("step","1")))
            if not 1 <= starts_at <= len(steps):
                raise ValueError("装配步骤无效")
            if inst.tag == "group":
                traverse(inst,ops,groups+[inst.get("name","子装配")],dest,starts_at)
            elif inst.tag == "instance":
                build(inst,ops,groups,dest,starts_at)
            else:
                raise ValueError("未知装配元素")
    traverse(root.find("assembly"),[],[],[])
    return {"id":root.get("id","MODEL"),"name":root.get("name","未命名工程"),"stage":limit,
            "steps":steps,"instances":instances,"parameters":[dict(n.attrib,number=resolved[k]) for k,n in params.items()]}, "\n".join(code)

