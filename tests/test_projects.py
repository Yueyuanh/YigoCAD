import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from uuid import uuid4

from fastapi import HTTPException
from backend.projects import Bundle, open_project, projects, save
from run import open_workbench


class ProjectDiskTests(unittest.TestCase):
    def test_portable_file_history_and_conflict(self):
        chat=uuid4()
        messages=[{"role":"user","text":str(i)} for i in range(40)]
        draft=Bundle(id=uuid4(),revision=0,name="轴承:实例",xml="<project/>",files={"part.xml":"<part/>"},
                     threads=[{"id":chat,"messages":messages},{"id":uuid4(),"messages":[]}],activeChat=chat,
                     sketchbook={"prompt":"按俯视图开孔","sheets":[{"name":"俯视","strokes":[[(1,2),(30,40)]]}]})
        with tempfile.TemporaryDirectory() as tmp,patch.dict(os.environ,YIGO_PROJECT_DIR=tmp):
            receipt=save(draft)
            path=Path(receipt["path"])
            self.assertEqual(path.parent,Path(tmp).resolve())
            contents=json.loads(path.read_text(encoding="utf-8"))
            self.assertEqual(contents["threads"][0]["messages"],messages)
            self.assertEqual(open_project(draft.id)["files"],draft.files)
            self.assertEqual(open_project(draft.id)["sketchbook"],draft.model_dump(mode="json")["sketchbook"])
            self.assertEqual(projects()["items"],[receipt])
            with self.assertRaises(HTTPException) as stale:
                save(draft)
            self.assertEqual(stale.exception.status_code,409)
            with patch("backend.projects.os.replace",side_effect=OSError):
                with self.assertRaises(HTTPException):
                    save(draft.model_copy(update={"revision":1}))
            self.assertEqual(open_project(draft.id)["revision"],1)
            self.assertEqual(list(path.parent.iterdir()),[path])
            self.assertEqual(save(draft.model_copy(update={"revision":1}))["revision"],2)

    def test_launcher_opens_running_service_without_starting_another(self):
        browser="run.os.startfile" if os.name=="nt" else "run.webbrowser.open"
        with patch("run.ready",return_value=True),patch(browser,return_value=True) as launch,patch("run.subprocess.Popen") as child:
            open_workbench(8765)
            launch.assert_called_once_with("http://127.0.0.1:8765/")
            child.assert_not_called()
