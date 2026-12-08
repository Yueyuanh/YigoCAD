import json
import subprocess
from functools import lru_cache
from pathlib import Path
from fastapi import HTTPException

ROOT=Path(__file__).resolve().parents[1]

@lru_cache(maxsize=24)
def geometry(code, fmt, part=None):
    try:
        result = subprocess.run(["node",str(ROOT/"backend/kernel.mjs")],input=json.dumps(
            {"code":code,"format":fmt,"part":part}).encode(),capture_output=True,timeout=180 if fmt=="interference" else 25,cwd=ROOT)
    except (OSError, subprocess.TimeoutExpired) as err:
        raise HTTPException(503,"SCULTA 内核不可用或计算超时") from err
    if result.returncode:
        raise HTTPException(422,result.stderr.decode(errors="replace")[:1000])
    return result.stdout
