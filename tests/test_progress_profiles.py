import io
import json
import os
import stat
import tempfile
import unittest
from unittest.mock import patch

from fastapi import HTTPException

from backend import local_profiles
from backend.app import Connection, SavedProfile, connect, forget_profile, save_profile
from backend.providers import get_provider
from backend.progress import model_stream


def collect(events):
    log=[]
    while True:
        try:
            log.append(next(events))
        except StopIteration as done:
            return log,done.value


def sse(events):
    return io.BytesIO("".join("data: "+json.dumps(e)+"\n\n" for e in events).encode())


class PublicProgressTests(unittest.TestCase):
    def test_public_plan_and_summaries_only(self):
        plan='{"plan":["修改轴孔","检查座孔"],"message":"完成"}'
        events=[
            {"type":"response.reasoning_text.delta","delta":"private-test-marker"},
            {"type":"response.reasoning_summary_text.delta","item_id":"item","delta":"尺寸"},
            {"type":"response.output_text.delta","delta":plan[:12]},
            {"type":"response.output_text.delta","delta":plan[12:]},
            {"type":"response.completed","response":{"output":[
                {"type":"reasoning","id":"item","summary":[{"type":"summary_text","text":"尺寸联动"}]},
                {"type":"message","content":[{"type":"output_text","text":plan}]}
            ]}},
        ]
        log,result=collect(model_stream(sse(events),"responses"))
        self.assertEqual(result,plan)
        self.assertEqual([e["detail"] for e in log if e["key"]=="summary-item-0"],["尺寸","尺寸联动"])
        self.assertEqual([e["detail"] for e in log if e["key"]=="plan"],["1. 修改轴孔\n2. 检查座孔"])
        self.assertNotIn("private-test-marker",str(log))

    def test_text_only_chat_progress(self):
        events=[{"choices":[{"delta":{"reasoning_content":"private-test-marker"}}]},
                {"choices":[{"delta":{"content":"OK"},"finish_reason":"stop"}]}]
        log,result=collect(model_stream(sse(events),"openai"))
        self.assertEqual(result,"OK")
        self.assertEqual([e["key"] for e in log],["output"])
        self.assertNotIn("private-test-marker",str(log))


class LocalProfileTests(unittest.TestCase):
    def test_save_use_replace_and_revoke(self):
        with tempfile.TemporaryDirectory() as folder,patch.dict(os.environ,YIGO_CONFIG_DIR=folder):
            request=Connection(protocol="responses",base="https://example.invalid/v1",model="fixture",key="fixture-only-key")
            saved=save_profile(request)["token"]
            path=local_profiles.profile_file(saved)
            if os.name=="nt":
                self.assertNotIn(b"fixture-only-key",path.read_bytes())
            else:
                self.assertEqual(stat.S_IMODE(path.stat().st_mode),0o600)
            self.assertEqual(get_provider(saved).key,request.key)
            edit=request.model_copy(update={"saved":saved,"key":"","model":"revised","persist":True})
            with patch("backend.app.inference",return_value="OK"):
                self.assertEqual(connect(edit)["token"],saved)
            self.assertEqual(get_provider(saved).model,"revised")
            with self.assertRaises(HTTPException):
                save_profile(edit.model_copy(update={"base":"https://other.invalid/v1"}))
            self.assertEqual(get_provider(saved).base,request.base)
            forget_profile(SavedProfile(saved=saved))
            self.assertFalse(path.exists())
            with self.assertRaises(HTTPException):
                get_provider(saved)
