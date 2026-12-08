"""Launch the local YigoCAD workbench."""
import os
import sys
import json
import shutil
import socket
import subprocess
import time
import urllib.request
import webbrowser
from pathlib import Path

ROOT = Path(__file__).resolve().parent
os.chdir(ROOT)
if sys.version_info[:2] == (3, 12) and (ROOT / ".deps").is_dir():
    sys.path.insert(0, str(ROOT / ".deps"))

def ready(url):
    try:
        with urllib.request.urlopen(url+"openapi.json",timeout=1) as response:
            return json.load(response).get("info",{}).get("title")=="意构 YigoCAD"
    except (OSError,ValueError):
        return False


def open_workbench(port):
    url=f"http://127.0.0.1:{port}/"
    if not ready(url):
        with socket.socket() as probe:
            if probe.connect_ex(("127.0.0.1",port))==0 and not ready(url):
                raise RuntimeError(f"端口 {port} 正在被其他程序使用，请检查 YIGO_PORT。")
        if os.name=="nt" and not shutil.which("node"):
            roots=[Path(os.getenv("ProgramFiles","C:/Program Files"))]
            paths=[p for root in roots for p in root.glob("node*/node.exe")]
            if paths:
                os.environ["PATH"]=str(paths[0].parent)+os.pathsep+os.getenv("PATH","")
        if not shutil.which("node") or not (ROOT/"node_modules/sculta-3d").is_dir():
            raise RuntimeError("缺少 Node.js 或 CAD 依赖。请参照 README 的启动步骤安装依赖。")
        logs=ROOT/".cache"
        logs.mkdir(exist_ok=True)
        logfile=logs/"launcher.log"
        with logfile.open("ab") as output:
            child=subprocess.Popen([sys.executable,str(ROOT/"run.py")],cwd=ROOT,stdin=subprocess.DEVNULL,
                stdout=output,stderr=subprocess.STDOUT,creationflags=getattr(subprocess,"CREATE_NO_WINDOW",0))
        for _ in range(120):
            if ready(url):
                break
            if child.poll() is not None:
                raise RuntimeError(f"服务启动失败，请查看日志 {logfile}")
            time.sleep(.25)
        else:
            raise RuntimeError(f"服务尚未就绪，请查看日志 {logfile}")
    if os.name=="nt":
        os.startfile(url)
    elif not webbrowser.open(url):
        raise RuntimeError(f"请在浏览器中打开 {url}")


if __name__ == "__main__" and "--open" in sys.argv:
    try:
        open_workbench(int(os.getenv("YIGO_PORT","8765")))
    except (OSError,RuntimeError,ValueError) as err:
        sys.exit(str(err))
elif __name__ == "__main__":
    import uvicorn
    uvicorn.run("backend.app:app", host="127.0.0.1", port=int(os.getenv("YIGO_PORT", "8765")))

