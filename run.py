"""Launch the local YigoCAD workbench."""
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
os.chdir(ROOT)
if sys.version_info[:2] == (3, 12) and (ROOT / ".deps").is_dir():
    sys.path.insert(0, str(ROOT / ".deps"))

if __name__ == "__main__":
    import uvicorn
    uvicorn.run("backend.app:app", host="127.0.0.1", port=int(os.getenv("YIGO_PORT", "8765")))

