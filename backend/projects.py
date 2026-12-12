"""On-disk project bundles containing editable XML and project chat history."""
import json
import os
import re
import subprocess
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from threading import Lock
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

router=APIRouter(prefix="/api/projects")
lock=Lock()


def folder():
    custom=os.getenv("YIGO_PROJECT_DIR")
    if custom:
        return Path(custom).expanduser().resolve()
    documents=Path.home()/"Documents"
    if os.name=="nt":
        import ctypes
        buf=ctypes.create_unicode_buffer(260)
        if ctypes.windll.shell32.SHGetFolderPathW(None,5,None,0,buf)==0:
            documents=Path(buf.value)
    return documents/"YigoCAD"


class Chat(BaseModel):
    id: UUID
    messages: list[dict]


class SketchSheet(BaseModel):
    name: str = Field(max_length=60)
    strokes: list[Annotated[list[tuple[int,int]], Field(min_length=1)]]


class Sketchbook(BaseModel):
    sheets: list[SketchSheet] = Field(max_length=8)
    prompt: str = ""


class Bundle(BaseModel):
    id: UUID
    revision: int = Field(ge=0)
    name: str = Field(min_length=1,max_length=256)
    xml: str = Field(min_length=1,max_length=180000)
    files: dict[str,str] = Field(default_factory=dict,max_length=32)
    threads: list[Chat] = Field(min_length=1)
    activeChat: UUID
    sketchbook: Sketchbook | None = None


def locate(project_id):
    return next(folder().glob("*_"+str(project_id)+".yigo.json"),None)


def read(path):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (ValueError,OSError) as err:
        raise HTTPException(500,"无法读取工程文件 · "+str(path)) from err


def info(data,path):
    return {k:data[k] for k in ("id","name","revision","updated")} | {"path":str(path)}


@router.get("")
def projects():
    try:
        items=[]
        for path in folder().glob("*_*.yigo.json"):
            try:
                items.append(info(read(path),path))
            except (KeyError,HTTPException):
                continue
        return {"items":sorted(items,key=lambda p:p["updated"],reverse=True),"folder":str(folder())}
    except OSError as err:
        raise HTTPException(500,"无法访问工程目录") from err


@router.get("/{project_id}")
def open_project(project_id: UUID):
    path=locate(project_id)
    if not path:
        raise HTTPException(404,"工程文件已移动或删除")
    return read(path) | {"path":str(path)}


class Reveal(BaseModel):
    id: UUID


@router.post("/reveal")
def reveal_file(req: Reveal):
    path=locate(req.id)
    if not path:
        raise HTTPException(404,"工程文件已移动或删除")
    if os.name!="nt":
        raise HTTPException(400,"请复制完整路径，在文件管理器中打开")
    try:
        subprocess.Popen(["explorer.exe","/select,",str(path)])
    except OSError as err:
        raise HTTPException(500,"无法打开资源管理器，请复制工程路径") from err
    return {"ok":True}


@router.post("")
def save(bundle: Bundle):
    ids={chat.id for chat in bundle.threads}
    if len(ids)!=len(bundle.threads) or bundle.activeChat not in ids:
        raise HTTPException(422,"对话编号不一致")
    with lock:
        try:
            root=folder()
            root.mkdir(parents=True,exist_ok=True)
            path=locate(bundle.id)
            revision=read(path)["revision"] if path else 0
            if revision!=bundle.revision:
                raise HTTPException(409,"磁盘工程已更改。请下载当前副本，或重新打开磁盘版本。")
            if not path:
                name=re.sub(r'[<>:"/\\|?*\x00-\x1f]',"_",bundle.name)[:50].rstrip(". ")
                path=root/f"{name}_{bundle.id}.yigo.json"
            data=bundle.model_dump(mode="json")
            data.update(revision=revision+1,updated=datetime.now(timezone.utc).isoformat())
            tmp=tempfile.NamedTemporaryFile(mode="w",encoding="utf-8",dir=root,delete=False)
            try:
                with tmp:
                    json.dump(data,tmp,ensure_ascii=False,indent=2)
                    tmp.flush()
                    os.fsync(tmp.fileno())
                os.replace(tmp.name,path)
            finally:
                Path(tmp.name).unlink(missing_ok=True)
            return info(data,path)
        except OSError as err:
            raise HTTPException(500,"工程未写入磁盘，请检查空间和目录权限 · "+str(folder())) from err
