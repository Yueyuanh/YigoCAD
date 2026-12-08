"""Nominal catalog dimensions and a small-deflection cantilever solver."""
import math
import xml.etree.ElementTree as ET

from .model import resolve, xml

CATALOG = {
    "washer_source":"https://www.fasten.it/en/norms/norm/din_en_iso_7089",
    "hole_source":"https://www.noramark.com/resources/charts/clearance-hole-chart/",
    "beam_source":"https://www.engr.mun.ca/~cdaley/6002/Lects_6002_19g.pdf",
    "columns":["bore","outer","thickness","clearance_medium"],
    "unit":"mm",
    "sizes":{"M3":[3.2,7,0.5,3.4],"M4":[4.3,9,0.8,4.5],"M5":[5.3,10,1,5.5],
             "M6":[6.4,12,1.6,6.6],"M8":[8.4,16,1.6,9],"M10":[10.5,20,2,11]}
}


def washer(source, files, size, position):
    if size not in CATALOG["sizes"] or not isinstance(position,list) or len(position)!=3:
        raise ValueError("需要目录中的规格和三个定位坐标")
    if any(type(n) not in (int,float) or not math.isfinite(n) or abs(n)>100000 for n in position):
        raise ValueError("垫圈坐标必须是有限的毫米数值")
    root=xml(source)
    for section in ("parameters","parts","stages","assembly"):
        if root.find(section) is None:
            ET.SubElement(root,section)
    combined=resolve(source,files)
    base="Washer7089"+size
    ids={n.get("id") for n in combined.iter()}
    name="ISO 7089 "+size+" 平垫圈"
    key=base
    i=1
    while {key,key+"ID",key+"OD",key+"T"} & ids:
        i+=1
        key=base+str(i)
    d,outer,t,_=CATALOG["sizes"][size]
    for suffix,label,value in [("ID","内径",d),("OD","外径",outer),("T","厚度",t)]:
        ET.SubElement(root.find("parameters"),"param",id=key+suffix,name=name+label,value=str(value))
    steps=root.find("stages")
    ET.SubElement(steps,"step",name="装配 "+size+" 垫圈",icon="circle-dot")
    step=str(len(steps))
    part=ET.SubElement(root.find("parts"),"part",id=key,name=name,color="#bfd0d4",
                       dims=" ".join(key+s for s in ("ID","OD","T")),source=CATALOG["washer_source"])
    ET.SubElement(part,"ring",name="平垫圈回转",step=step,ro=key+"OD/2",ri=key+"ID/2",h=key+"T")
    x,y,z=position
    ET.SubElement(root.find("assembly"),"instance",ref=key,x=str(x),y=str(y),z=f"{z}+{key}T/2",step=step)
    return ET.tostring(root,encoding="unicode")


def cantilever(length, width, height, modulus, load):
    for n in (length,width,height,modulus,load):
        if not math.isfinite(n) or n<=0 or n>1e9:
            raise ValueError("尺寸、弹性模量与端载需为有限正数")
    inertia=width*height**3/12
    stiffness=modulus*1000*inertia
    tip=load*length**3/(3*stiffness)
    stress=load*length*height/(2*inertia)
    points=[]
    for i in range(33):
        x=i*length/32
        points.append([x,load*x*x*(3*length-x)/(6*stiffness)])
    warnings=[]
    if length/height<10:
        warnings.append("跨高比小于 10，剪切变形可能影响结果。")
    if tip/length>.05:
        warnings.append("挠度超过跨长的 5%，请复核小挠度假设。")
    return dict(displacement=tip,stress=stress,inertia=inertia,reaction=load,moment=load*length,
                points=points,warnings=warnings)
