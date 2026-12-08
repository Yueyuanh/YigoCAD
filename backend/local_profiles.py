"""Local, revocable model profiles. The browser holds only opaque handles."""
import ctypes
from ctypes import wintypes
import json
import os
from pathlib import Path
import re
import secrets
import tempfile

from fastapi import HTTPException


class Blob(ctypes.Structure):
    _fields_=[("size",wintypes.DWORD),("data",ctypes.c_void_p)]


def windows_protect(data, *, decrypt=False):
    source=ctypes.create_string_buffer(data)
    input_blob=Blob(len(data),ctypes.cast(source,ctypes.c_void_p))
    output=Blob()
    crypt=ctypes.windll.crypt32
    operation=crypt.CryptUnprotectData if decrypt else crypt.CryptProtectData
    if not operation(ctypes.byref(input_blob),None,None,None,None,1,ctypes.byref(output)):
        raise OSError("Windows 无法使用当前账户保护或解锁模型配置")
    try:
        return ctypes.string_at(output.data,output.size)
    finally:
        ctypes.windll.kernel32.LocalFree(ctypes.c_void_p(output.data))


def directory():
    override=os.getenv("YIGO_CONFIG_DIR")
    if override:
        return Path(override)
    if os.name=="nt":
        return Path(os.environ["LOCALAPPDATA"])/"YigoCAD"/"profiles"
    return Path(os.getenv("XDG_CONFIG_HOME") or Path.home()/".config")/"yigocad"/"profiles"


def profile_file(handle):
    if not re.fullmatch(r"saved_[A-Za-z0-9_-]{43}",handle):
        raise HTTPException(400,"模型配置编号无效")
    return directory()/(handle+".config")


def load(handle):
    try:
        raw=profile_file(handle).read_bytes()
        return json.loads(windows_protect(raw,decrypt=True) if os.name=="nt" else raw)
    except FileNotFoundError as err:
        raise HTTPException(401,"本机保存的模型配置已删除，请重新保存") from err
    except (OSError,ValueError) as err:
        raise HTTPException(500,"无法读取本机模型配置，请检查账户与文件权限") from err


def save(profile,handle=None):
    handle=handle or "saved_"+secrets.token_urlsafe(32)
    path=profile_file(handle)
    try:
        path.parent.mkdir(mode=0o700,parents=True,exist_ok=True)
        data=json.dumps(profile,ensure_ascii=False).encode("utf-8")
        if os.name=="nt":
            data=windows_protect(data)
        tmp=tempfile.NamedTemporaryFile(dir=path.parent,delete=False)
        name=Path(tmp.name)
        try:
            with tmp:
                tmp.write(data)
            name.replace(path)
        finally:
            name.unlink(missing_ok=True)
    except OSError as err:
        raise HTTPException(500,"无法写入本机模型配置，请检查账户与文件权限") from err
    return handle


def forget(handle):
    try:
        profile_file(handle).unlink(missing_ok=True)
    except OSError as err:
        raise HTTPException(500,"无法删除本机配置，请检查文件权限") from err
