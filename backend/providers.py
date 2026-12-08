"""Session-scoped credentials and provider-independent CAD actions."""
import base64
import json
import os
import re
import secrets
import socket
import time
import urllib.error
import urllib.request
import xml.etree.ElementTree as ET
from dataclasses import dataclass
from pathlib import Path
from threading import Lock
from urllib.parse import urlsplit

from fastapi import HTTPException

from . import local_profiles
from .interference import check_interference, summary
from .engineering import CATALOG, washer
from .model import xml
from .progress import activity, model_stream, plan_event, public_summaries, responses_text

SPEC=(Path(__file__).resolve().parents[1]/"AGENT-SPEC.md").read_text(encoding="utf-8-sig")
sessions={}
lock=Lock()


@dataclass(frozen=True)
class Provider:
    protocol: str
    base: str
    model: str
    key: str
    vision: bool=False
    effort: str = ""


def environment():
    model=os.getenv("YIGO_AI_MODEL")
    key=os.getenv("YIGO_AI_KEY")
    if model and key:
        return validate_provider(os.getenv("YIGO_AI_PROTOCOL","openai"),os.getenv("YIGO_AI_BASE_URL","https://api.openai.com/v1"),model,key,
                                 os.getenv("YIGO_AI_VISION","").lower() in ("1","true"),os.getenv("YIGO_AI_EFFORT",""))
    return None


def validate_provider(protocol,base,model,key,vision,effort=""):
    base=base.strip().rstrip("/")
    u=urlsplit(base)
    local=u.hostname in ("localhost","127.0.0.1","::1")
    if not u.hostname or u.query or u.fragment or u.username or u.password or not (u.scheme=="https" or local and u.scheme=="http"):
        raise ValueError("请输入 HTTPS 服务地址，本机服务也可使用 HTTP")
    if protocol not in ("openai","anthropic","responses") or not model.strip():
        raise ValueError("请选择协议并填写模型 ID")
    if effort not in ("","low","medium","high"):
        raise ValueError("不支持的推理强度")
    if not key.strip() and not local:
        raise ValueError("远程服务需要 API Key")
    return Provider(protocol,base,model.strip(),key.strip(),vision,effort)


def remember(provider):
    token=secrets.token_urlsafe(32)
    with lock:
        now=time.monotonic()
        for k,(expiry,_) in list(sessions.items()):
            if expiry<now:
                del sessions[k]
        if len(sessions)>=256:
            del sessions[next(iter(sessions))]
        sessions[token]=(now+43200,provider)
    return token


def get_provider(token):
    if token=="local":
        return None
    if not token or token=="environment":
        return environment()
    if token.startswith("saved_"):
        return validate_provider(**local_profiles.load(token))
    with lock:
        expires,provider=sessions.get(token,(0,None))
        if expires<time.monotonic():
            sessions.pop(token,None)
            raise HTTPException(401,"模型会话已过期，请在模型设置中重新连接")
    return provider


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args):
        return None


def inference_events(provider,system,text,image=None,probe=False,live=False,summary=True,streaming=True):
    headers={"Content-Type":"application/json","User-Agent":"YigoCAD/0.3.0"}
    binary=None
    if image and provider.vision:
        prefix="data:image/jpeg;base64,"
        if not isinstance(image,str) or not image.startswith(prefix) or len(image)>1500000:
            raise ValueError("标注图像格式或大小不受支持")
        binary=image[len(prefix):]
        if not base64.b64decode(binary,validate=True).startswith(b"\xff\xd8"):
            raise ValueError("标注图像无效")
    if provider.protocol=="anthropic":
        content=[{"type":"text","text":text}]
        if binary:
            content.append({"type":"image","source":{"type":"base64","media_type":"image/jpeg","data":binary}})
        endpoint=provider.base+"/messages"
        headers.update({"x-api-key":provider.key,"anthropic-version":"2023-06-01"})
        body={"model":provider.model,"system":system,"messages":[{"role":"user","content":content}],"max_tokens":64 if probe else 8192}
    elif provider.protocol=="responses":
        endpoint=provider.base if provider.base.endswith("/responses") else provider.base+"/responses"
        if provider.key:
            headers["Authorization"]="Bearer "+provider.key
        headers["Accept"]="text/event-stream, application/json"
        content=[{"type":"input_text","text":text}]
        if binary:
            content.append({"type":"input_image","image_url":image})
        body={"model":provider.model,"instructions":system,"input":[{"role":"user","content":content}],
              "store":False,"stream":True}
        if provider.effort:
            body["reasoning"]={"effort":provider.effort}
    else:
        endpoint=provider.base+"/chat/completions"
        if provider.key:
            headers["Authorization"]="Bearer "+provider.key
        content=[{"type":"text","text":text},{"type":"image_url","image_url":{"url":image}}] if binary else text
        body={"model":provider.model,"messages":[{"role":"system","content":system},{"role":"user","content":content}]}
    if live and streaming and provider.protocol!="responses":
        body["stream"]=True
        headers["Accept"]="text/event-stream, application/json"
    if live and summary and provider.protocol=="responses":
        body.setdefault("reasoning",{})["summary"]="auto"
    if live:
        yield activity("request","正在请求模型",provider.model+" · 等待服务商响应")
    req=urllib.request.Request(endpoint,data=json.dumps(body).encode(),headers=headers)
    try:
        with urllib.request.build_opener(NoRedirect).open(req,timeout=100) as res:
            if live:
                yield activity("connected","服务商连接已建立","等待模型输出")
            if res.headers.get_content_type()=="text/event-stream":
                answer=yield from model_stream(res,provider.protocol)
            else:
                data=json.loads(res.read(3000000))
                if provider.protocol=="anthropic":
                    answer="".join(v["text"] for v in data["content"] if v.get("type")=="text")
                elif provider.protocol=="responses":
                    yield from public_summaries(data)
                    answer=responses_text(data)
                else:
                    answer=data["choices"][0]["message"]["content"]
        if not isinstance(answer,str) or not answer.strip():
            raise ValueError()
        if live:
            yield activity("received","已接收完整回复",f"{len(answer)} 个输出字符")
        return answer.strip()
    except urllib.error.HTTPError as err:
        try:
            upstream=err.read(8192).decode("utf-8",errors="replace").lower() if live and err.code in (400,422) else ""
        finally:
            err.close()
        if live and summary and provider.protocol=="responses" and "summary" in upstream:
            yield activity("summary-unavailable","服务商未接受摘要选项","正在使用建模事件继续")
            return (yield from inference_events(provider,system,text,image,probe,live,False,streaming))
        if live and streaming and provider.protocol!="responses" and "stream" in upstream:
            yield activity("batch","服务商未接受流式输出","等待完整方案")
            return (yield from inference_events(provider,system,text,image,probe,live,summary,False))
        desc={401:"请检查此服务的密钥是否有效",403:"服务拒绝访问，请核对模型授权与服务商访问策略",
              404:"模型或服务路径不存在",429:"配额或请求频率受限"}.get(err.code,"请求被服务拒绝")
        if err.code==403 and err.headers.get_content_type()=="text/html":
            desc="网关返回 HTML 拒绝页，请核对基础路径及网关访问策略"
        raise HTTPException(502,f"模型服务 HTTP {err.code} · {desc}（POST {urlsplit(endpoint).path}）") from err
    except (urllib.error.URLError,socket.timeout,OSError) as err:
        raise HTTPException(502,"模型服务未响应，请检查地址、网络和服务状态") from err
    except (ValueError,KeyError,IndexError,TypeError) as err:
        raise HTTPException(502,"模型未返回文本，请核对所选协议和模型 ID") from err


def inference(*args,**kwargs):
    events=inference_events(*args,**kwargs)
    while True:
        try:
            next(events)
        except StopIteration as done:
            return done.value


def semantic_context(context,model):
    context=dict(context)
    picture=context.pop("image",None)
    if context.get("sketches"):
        context["sketch_canvas"]={"width":800,"height":500,"origin":"top-left","unit":"pixel"}
        return context,picture
    a=context.get("annotation")
    if not a:
        return context,None
    inst={i["key"]:i for i in model["instances"]}
    params={p["id"]:p for p in model["parameters"]}
    points=a.get("points",[])[:256]
    targets={}
    for p in points:
        i=inst.get(p.get("part"))
        if not i:
            continue
        feature=p.get("feature","")
        t=targets.setdefault((i["key"],feature),dict(part=i["ref"],name=i["name"],instance=i["path"],feature=feature,
                                                     dimensions={},world_start_mm=p.get("world"),samples=0))
        t["samples"]+=1
        t["world_end_mm"]=p.get("world")
        for k in p.get("dimensions",[]):
            if k in params:
                t["dimensions"][k]={"name":params[k].get("name"),"mm":params[k]["number"],"expression":params[k]["value"]}
    indices=sorted({round(i*(len(points)-1)/min(31,max(1,len(points)-1))) for i in range(min(32,len(points)))})
    stroke=[{k:points[i].get(k) for k in ("u","v","world","part","feature")} for i in indices]
    context["annotation"]={"targets":list(targets.values()),"stroke":stroke,"camera":a.get("camera"),
        "look_at":a.get("target"),"projection":a.get("projection"),"view_matrix":a.get("viewMatrix"),
        "interpretation":"已命中模型" if targets else "仅有屏幕笔迹，没有命中实体，请确认目标"}
    return context,picture


def apply_answer(answer,source,files):
    data=json.loads(re.sub(r"^\s*```(?:json)?\s*|\s*```\s*$","",answer))
    if not isinstance(data,dict) or data.get("spec")!="1.0" or not isinstance(data.get("message"),str) or not data["message"].strip():
        raise ValueError("需要 spec=1.0、action 与 message")
    action=data.get("action")
    if action=="replace_project":
        if not isinstance(data.get("xml"),str):
            raise ValueError("replace_project 缺少完整 XML")
        source=data["xml"]
        root=xml(source)
        if root.tag!="project" or root.get("unit","mm")!="mm":
            raise ValueError("需要毫米制 project 文档")
        children={"project":{"parameters","stages","parts","assembly","include"},
                  "parameters":{"param"},"stages":{"step"},"parts":{"part"},
                  "part":{"box","cyl","ring","arch","extrude","bevel"},
                  "assembly":{"group","instance"},"group":{"group","instance"}}
        for element in root.iter():
            for child in element:
                if child.tag not in children.get(element.tag,set()):
                    raise ValueError(f"{element.tag} 中的元素 {child.tag} 不受支持")
        for section in ("parameters","stages","parts","assembly"):
            if len(root.findall(section))!=1:
                raise ValueError("主工程需恰好一个 "+section+" 节点")
    elif action=="insert_washer":
        source=washer(source,files,data.get("size"),data.get("position"))
    elif action=="set_parameters":
        values=data.get("values")
        if not isinstance(values,dict) or not values or any(not isinstance(v,str) or not v.strip() for v in values.values()):
            raise ValueError("values 需要用参数 ID 映射非空表达式字符串")
        changed=set()
        updated=dict(files)
        for name,body in [("",source),*files.items()]:
            root=xml(body)
            touched=False
            for p in root.findall("parameters/param"):
                k=p.get("id")
                if k in values:
                    p.set("value",values[k]);changed.add(k);touched=True
            if touched:
                result=ET.tostring(root,encoding="unicode")
                if name:
                    updated[name]=result
                else:
                    source=result
        if changed!=set(values):
            raise ValueError("参数 ID 不存在")
        files=updated
    elif action!="clarify":
        raise ValueError("未知 Agent 动作")
    return source,data["message"],files


def proposal_events(provider,source,files,message,context,model,validate,live=False):
    semantics,image=semantic_context(context,model)
    payload=dict(instruction=message,context=semantics,project_xml=source,files=files,catalog=CATALOG)
    used_text_fallback=False
    attempt=0
    report=None
    while True:
        prompt=json.dumps(payload,ensure_ascii=False)
        try:
            if live:
                reply=yield from inference_events(provider,SPEC,prompt,image,live=True)
            else:
                reply=inference(provider,SPEC,prompt,image)
        except HTTPException as err:
            rejected_image=any(f"HTTP {status} " in str(err.detail) for status in (400,415,422))
            if not (image and provider.vision and rejected_image):
                raise
            image=None
            used_text_fallback=True
            if live:
                yield activity("annotation","改用标注几何文本")
                reply=yield from inference_events(provider,SPEC,prompt,live=True)
            else:
                reply=inference(provider,SPEC,prompt)
        try:
            action=json.loads(re.sub(r"^\s*```(?:json)?\s*|\s*```\s*$","",reply))
            if isinstance(action,dict) and action.get("action")=="check_interference" and action.get("spec")=="1.0":
                if report is not None:
                    return source,summary(report),files
                if live:
                    yield activity("interference","正在计算整机干涉","按当前装配位姿检查实体交集")
                report=check_interference(source,files)
                payload["tool_result"]={"tool":"check_interference","report":report}
                if live:
                    yield activity("interference-result","整机干涉检查完成",summary(report))
                continue
            candidate,explanation,updated=apply_answer(reply,source,files)
            if report is not None and candidate==source and updated==files:
                explanation+="\n\n"+summary(report)
            if live:
                plan=plan_event(reply[:4096])
                if plan:
                    yield plan
                yield activity("decision","已解析模型方案",("待几何校验 · " if candidate!=source or updated!=files else "")+explanation[:500])
            if candidate!=source or updated!=files:
                yield from validate(candidate,updated) or ()
            if used_text_fallback:
                explanation+="（本次标注已使用几何文本处理。）"
            return candidate,explanation,updated
        except (TypeError,ValueError,KeyError,ET.ParseError,HTTPException) as err:
            reason=str(getattr(err,"detail",err))[:900]
            if attempt:
                raise HTTPException(422,"Agent 计划未通过校验 · "+reason) from err
            attempt+=1
            yield {"type":"retry","message":"方案校验未通过，正在修正。"}
            payload["validation_error"]=reason
            payload["previous_response"]=reply[:20000]

def propose(*args):
    events=proposal_events(*args)
    while True:
        try:
            next(events)
        except StopIteration as done:
            return done.value
