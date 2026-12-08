import json
import subprocess
from functools import lru_cache
from pathlib import Path
import xml.etree.ElementTree as ET

from fastapi import FastAPI, HTTPException
from fastapi.responses import Response, FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from .assistant import assistant, enabled
from .model import compile_model

ROOT = Path(__file__).resolve().parents[1]
app = FastAPI(title="意构 YigoCAD")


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


@app.get("/api/example")
def example():
    return {"xml":(ROOT/"examples/bearing.xml").read_text(encoding="utf-8-sig"),"ai":enabled()}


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
    try:
        updated, message, files = assistant(req.xml,req.files,req.message,req.context,model)
    except Exception as err:
        raise HTTPException(502,"模型服务未返回有效结果，请检查服务地址、密钥和模型名称。") from err
    candidate = Project(xml=updated,files=files)
    result,_=compile(candidate)
    return {"xml":updated,"files":files,"message":message,"steps":len(result["steps"])}


@app.get("/")
def index():
    return FileResponse(ROOT/"web/index.html")


app.mount("/web", StaticFiles(directory=ROOT/"web"), name="web")
app.mount("/three", StaticFiles(directory=ROOT/"node_modules/three"), name="three")
app.mount("/icons", StaticFiles(directory=ROOT/"node_modules/lucide/dist/umd"), name="icons")

