import json
import subprocess
from functools import lru_cache
from pathlib import Path
import xml.etree.ElementTree as ET

from fastapi import FastAPI, HTTPException
from fastapi.responses import Response, FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from .assistant import assistant
from .providers import SPEC, environment, validate_provider, get_provider, remember, inference, propose
from .engineering import CATALOG, washer, cantilever
from starlette.middleware.trustedhost import TrustedHostMiddleware
from .model import compile_model

ROOT = Path(__file__).resolve().parents[1]
app = FastAPI(title="意构 YigoCAD",version="0.2.1")
app.add_middleware(TrustedHostMiddleware,allowed_hosts=["localhost","127.0.0.1","[::1]","testserver"])


class Project(BaseModel):
    xml: str = Field(max_length=180000)
    files: dict[str,str] = Field(default_factory=dict, max_length=32)
    stage: int | None = None


class Download(Project):
    format: str
    part: str | None = None


class Instruction(Project):
    message: str = Field(max_length=5000)
    context: dict = Field(default_factory=dict)
    provider: str | None = Field(default=None,max_length=96)


def compile(req):
    try:
        if sum(map(len,req.files.values()))>500000:
            raise ValueError("引用文件过大")
        return compile_model(req.xml,req.files,req.stage)
    except (ValueError, KeyError, ArithmeticError, SyntaxError, ET.ParseError, RecursionError, IndexError) as error:
        raise HTTPException(422, "XML 建模错误 · " + str(error)) from error


@lru_cache(maxsize=24)
def geometry(code, fmt, part=None):
    try:
        result = subprocess.run(["node",str(ROOT/"backend/kernel.mjs")],input=json.dumps(
            {"code":code,"format":fmt,"part":part}).encode(),capture_output=True,timeout=25,cwd=ROOT)
    except (OSError, subprocess.TimeoutExpired) as err:
        raise HTTPException(503,"SCULTA 内核不可用或计算超时") from err
    if result.returncode:
        raise HTTPException(422,result.stderr.decode(errors="replace")[:1000])
    return result.stdout


def suggested_model():
    try:
        data=json.loads((ROOT/"model.local.json").read_text(encoding="utf-8-sig"))
        if not isinstance(data,dict) or not all(isinstance(data.get(k),str) and data[k] for k in ("label","protocol","model","base")):
            return None
        return {k:data[k] for k in ("label","protocol","model","base","effort") if isinstance(data.get(k),str)}
    except (OSError,ValueError):
        return None


@app.get("/api/example")
def example():
    return {"xml":(ROOT/"examples/bearing.xml").read_text(encoding="utf-8-sig"),"suggested":suggested_model(),"ai":bool(environment()),"model":environment().model if environment() else None, "vision":bool(environment() and environment().vision)}


@app.post("/api/build")
def build(req: Project):
    model, code = compile(req)
    model["meshes"] = json.loads(geometry(code,"mesh")) if code else {}
    return model


@app.get("/api/slide")
def slide():
    files=ROOT/"examples"
    return {"xml":(files/"slide_assembly.xml").read_text(encoding="utf-8-sig"),
            "files":{"slider_part.xml":(files/"slider_part.xml").read_text(encoding="utf-8-sig")}}


@app.post("/api/export")
def export(req: Download):
    model, code = compile(req)
    if req.format not in ("stl","step","svg") or not code:
        raise HTTPException(422,"请选择实体和支持的格式")
    if req.part and not any(i["key"]==req.part and i["live"] for i in model["instances"]):
        raise HTTPException(422,"所选实例不在当前历史位置")
    return Response(geometry(code,req.format,req.part),media_type="image/svg+xml" if req.format=="svg" else "application/octet-stream")


@app.post("/api/plan")
def plan(req: Instruction):
    model, _ = compile(req)
    provider=get_provider(req.provider)
    if provider:
        def validate(source,files):
            draft=Project(xml=source,files=files)
            result,_=compile(draft)
            for stage in range(1,len(result["steps"])+1):
                build(draft.model_copy(update={"stage":stage}))
        updated,message,files=propose(provider,req.xml,req.files,req.message,req.context,model,validate)
    else:
        updated,message,files=assistant(req.xml,req.files,req.message,req.context,model)
    candidate = Project(xml=updated,files=files)
    result,_=compile(candidate)
    return {"xml":updated,"files":files,"message":message,"steps":len(result["steps"])}


class Connection(BaseModel):
    protocol: str
    base: str = Field(max_length=512)
    model: str = Field(max_length=160)
    key: str = Field(default="",max_length=4096,repr=False)
    vision: bool = False
    effort: str = Field(default="",max_length=12)


@app.post("/api/connect")
def connect(req: Connection):
    try:
        profile=validate_provider(**req.model_dump())
    except ValueError as err:
        raise HTTPException(422,str(err)) from err
    inference(profile,"You are testing an API connection. Reply with OK.","Reply OK.",probe=True)
    return {"token":remember(profile),"model":profile.model,"vision":profile.vision}


@app.get("/api/engineering")
def engineering():
    return CATALOG


@app.get("/api/spec")
def spec():
    return Response(SPEC,media_type="text/plain; charset=utf-8")


class Washer(Project):
    size: str
    position: list[float] = Field(min_length=3,max_length=3)


@app.post("/api/washer")
def add_washer(req: Washer):
    compile(req)
    try:
        source=washer(req.xml,req.files,req.size,req.position)
    except ValueError as err:
        raise HTTPException(422,str(err)) from err
    model=build(Project(xml=source,files=req.files))
    return {"xml":source,"files":req.files,"model":model}


class Beam(BaseModel):
    length: float = Field(ge=0.000001,le=100000)
    width: float = Field(ge=0.000001,le=100000)
    height: float = Field(ge=0.000001,le=100000)
    modulus: float = Field(gt=0.0001,le=100000)
    load: float = Field(gt=0,le=100000000)


@app.post("/api/simulate")
def simulate(req: Beam):
    try:
        return cantilever(**req.model_dump())
    except (ValueError,ArithmeticError) as err:
        raise HTTPException(422,"计算输入超出可用范围") from err


@app.get("/")
def index():
    return FileResponse(ROOT/"web/index.html")


app.mount("/web", StaticFiles(directory=ROOT/"web"), name="web")
app.mount("/three", StaticFiles(directory=ROOT/"node_modules/three"), name="three")
app.mount("/icons", StaticFiles(directory=ROOT/"node_modules/lucide/dist/umd"), name="icons")

