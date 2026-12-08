"""Run with python -m unittest discover -s tests (FastAPI and npm dependencies installed)."""
import json
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from fastapi import HTTPException
from backend.app import Instruction, Project, Connection, Washer, add_washer, build, connect, example, plan
from backend.engineering import cantilever
from backend.providers import apply_answer, inference, validate_provider


class Endpoint(BaseHTTPRequestHandler):
    def log_message(self,*args):
        pass

    def do_POST(self):
        payload=json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        self.server.calls.append((self.path,payload))
        self.server.auth.append(self.headers.get("Authorization"))
        reply=self.server.answers.pop(0)
        if isinstance(reply,bytes):
            self.send_response(200)
            self.send_header("Content-Type","text/event-stream; charset=utf-8")
            self.end_headers()
            self.wfile.write(reply)
            return
        if isinstance(reply,int):
            self.send_error(reply)
            return
        reply=reply if isinstance(reply,str) else json.dumps(reply)
        result=({"content":[{"type":"text","text":reply}]} if self.path.endswith("/messages")
                else {"choices":[{"message":{"content":reply}}]})
        if self.path.endswith("/responses"):
            result={"status":"completed","output":[{"type":"reasoning","summary":[]},{"type":"message","content":[{"type":"output_text","text":reply}]}]}
        self.send_response(200)
        self.send_header("Content-Type","application/json")
        self.end_headers()
        self.wfile.write(json.dumps(result).encode())


class WorkbenchTests(unittest.TestCase):
    def setUp(self):
        self.xml=example()["xml"]
        self.server=ThreadingHTTPServer(("127.0.0.1",0),Endpoint)
        self.server.calls=[]
        self.server.auth=[]
        self.server.answers=[]
        threading.Thread(target=self.server.serve_forever,daemon=True).start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)

    def provider(self,protocol,vision=False):
        self.server.answers.append("OK")
        configuration=Connection(protocol=protocol,base=f"http://127.0.0.1:{self.server.server_port}/v1",
                                 model="fixture",vision=vision)
        return connect(configuration)["token"]

    def test_text_model_retries_invalid_parameter_then_rebuilds(self):
        token=self.provider("openai")
        self.server.answers.extend([
            {"action":"set_parameters","spec":"1.0","values":{"D":"D"},"message":"调整孔径"},
            {"action":"set_parameters","spec":"1.0","values":{"D":"32"},"message":"已修改"},
        ])
        points=[dict(part="p4",feature="内圈回转",u=.4,v=.5,world=[10,3,4],dimensions=["D"])]
        result=plan(Instruction(xml=self.xml,provider=token,message="这里改为 32",context={
            "annotation":{"points":points},"image":"must not be transmitted"}))
        self.assertEqual(build(Project(xml=result["xml"]))["meshes"]["p2"]["size"][0],50)
        path,body=self.server.calls[-1]
        for _,attempt in self.server.calls[-2:]:
            system=attempt["messages"][0]
            self.assertEqual(system["role"],"system")
            self.assertIn("装配接口：先规划，再生成特征",system["content"])
            self.assertIn('op="cut"',system["content"])
        self.assertEqual(path,"/v1/chat/completions")
        content=body["messages"][1]["content"]
        self.assertIsInstance(content,str)
        self.assertNotIn("must not be transmitted",content)
        user=json.loads(content)
        self.assertIn("validation_error",user)
        target=user["context"]["annotation"]["targets"][0]
        self.assertEqual(target["part"],"inner")
        self.assertEqual(target["dimensions"]["D"]["mm"],28)
        self.assertEqual(target["world_start_mm"],[10,3,4])

    def test_responses_connection_and_model_edit(self):
        base=f"http://127.0.0.1:{self.server.server_port}"
        self.server.answers.extend(["OK",{"spec":"1.0","action":"set_parameters","values":{"D":"32"},"message":"已修改"}])
        token=connect(Connection(protocol="responses",base=base,model="fixture",key="test-only",effort="medium",vision=True))["token"]
        result=plan(Instruction(xml=self.xml,provider=token,message="轴孔改为 32",context={
            "annotation":{"points":[]},"image":"data:image/jpeg;base64,/9j/2Q=="}))
        self.assertEqual(build(Project(xml=result["xml"]))["meshes"]["p2"]["size"][0],50)
        for path,body in self.server.calls:
            self.assertEqual(path,"/responses")
            self.assertIs(body["store"],False)
            self.assertIs(body["stream"],True)
            self.assertEqual(body["reasoning"],{"effort":"medium"})
            self.assertIn("instructions",body)
        self.assertEqual(self.server.auth,["Bearer test-only"]*2)
        self.assertEqual(body["input"][0]["content"][1]["type"],"input_image")

    def test_agent_requests_measured_intersection(self):
        source='<project><parameters/><stages><step name="组装"/></stages><parts><part id="block"><box x="10" y="10" z="10"/></part></parts><assembly><instance ref="block"/><instance ref="block" x="5"/><instance ref="block" x="15"/></assembly></project>'
        token=self.provider("openai")
        self.server.answers.extend([{"spec":"1.0","action":"check_interference","message":"检查"},
                                    {"spec":"1.0","action":"clarify","message":"得到实测结果。"}])
        result=plan(Instruction(xml=source,provider=token,message="检查整机干涉"))
        report=json.loads(self.server.calls[-1][1]["messages"][1]["content"])["tool_result"]["report"]
        self.assertEqual(report["pairs"],3)
        self.assertEqual(len(report["collisions"]),1)
        self.assertAlmostEqual(report["collisions"][0]["volume_mm3"],500)
        self.assertEqual(report["unknown"],[])
        self.assertEqual(result["xml"],source)

    def test_responses_stream_and_route_diagnostics(self):
        endpoint=f"http://127.0.0.1:{self.server.server_port}/v1/responses"
        provider=validate_provider("responses",endpoint+"/","fixture","",False)
        self.server.answers.extend([
            b'data: {"type":"response.output_text.delta","delta":"O"}\n\n'
            b'data: {"type":"response.output_text.delta","delta":"K"}\n\n'
            b'data: {"type":"response.completed","response":{"status":"completed","output":[]}}\n\n',
            b'data: {"type":"response.output_text.delta","delta":"partial"}\n\n',
            403,
        ])
        self.assertEqual(inference(provider,"test","reply"),"OK")
        self.assertEqual(self.server.calls[0][0],"/v1/responses")
        with self.assertRaises(HTTPException) as stream_error:
            inference(provider,"test","reply")
        self.assertIn("完成事件",stream_error.exception.detail)
        with self.assertRaises(HTTPException) as denied:
            inference(provider,"test","reply")
        self.assertIn("HTTP 403",denied.exception.detail)
        self.assertIn("HTML",denied.exception.detail)
        self.assertIn("POST /v1/responses",denied.exception.detail)

    def test_anthropic_image_then_text_fallback(self):
        token=self.provider("anthropic",True)
        self.server.answers.extend([415,{"spec":"1.0","action":"clarify","message":"请选择目标。"}])
        result=plan(Instruction(xml=self.xml,provider=token,message="这里",context={
            "annotation":{"points":[]},"image":"data:image/jpeg;base64,/9j/2Q=="}))
        self.assertEqual(result["xml"],self.xml)
        self.assertIn("几何文本",result["message"])
        path,image=self.server.calls[-2]
        self.assertEqual(path,"/v1/messages")
        self.assertEqual(image["messages"][0]["content"][1]["type"],"image")
        self.assertEqual(len(self.server.calls[-1][1]["messages"][0]["content"]),1)

    def test_invalid_replacement_and_expired_session(self):
        with self.assertRaises(ValueError):
            apply_answer(json.dumps({"spec":"1.0","action":"replace_project","message":"x","xml":"<project><unsupported/></project>"}),self.xml,{})
        with self.assertRaises(HTTPException) as err:
            plan(Instruction(xml=self.xml,provider="expired",message="test"))
        self.assertEqual(err.exception.status_code,401)

    def test_nominal_washer_and_beam_units(self):
        added=add_washer(Washer(xml=self.xml,size="M8",position=[0,0,90]))
        mesh=added["model"]["meshes"]["p5"]
        for actual,expected in zip(mesh["size"],[16,16,1.6]):
            self.assertAlmostEqual(actual,expected)
        self.assertEqual(len(build(Project(xml=added["xml"],stage=5))["meshes"]),5)
        result=cantilever(100,10,10,200,10)
        self.assertAlmostEqual(result["displacement"],.02)
        self.assertAlmostEqual(result["stress"],6)
        self.assertAlmostEqual(result["points"][-1][1],result["displacement"])
        self.assertTrue(cantilever(20,10,10,200,10)["warnings"])
