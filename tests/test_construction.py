import json
import unittest
import xml.etree.ElementTree as ET
from unittest.mock import patch

from backend.app import Project, build, example, frames, describe, geometry, slide
from backend.providers import proposal_events, Provider


class ConstructionTests(unittest.TestCase):
    def test_each_feature_has_its_own_exact_geometry(self):
        source=example()["xml"]
        start,*updates=frames(source,{},geometry)
        self.assertEqual(start["meshes"],{})
        self.assertEqual(len(updates),10)
        self.assertEqual([e["feature"]["stage"] for e in updates[:3]],[1,1,1])
        volumes=[e["mesh"]["volume"] for e in updates[:5]]
        self.assertTrue(all(a>b for a,b in zip(volumes,volumes[1:])))
        meshes={}
        for event in updates:
            feature=event["feature"]
            self.assertEqual(ET.fromstring(feature["xml"]).get("name"),feature["name"])
            meshes[feature["key"]]=event["mesh"]
        self.assertEqual(meshes,build(Project(xml=source))["meshes"])

    def test_edit_keeps_common_prefix_and_instances(self):
        base=slide()
        source=ET.fromstring(base["xml"])
        ET.SubElement(source.find("stages"),"step",name="复制滑台")
        ET.SubElement(source.find("assembly"),"instance",ref="carriage",name="滑台副本",x="40",step="4")
        _,before=describe(base["xml"],base["files"])
        updated=ET.tostring(source,encoding="unicode")
        start,frame=list(frames(updated,base["files"],geometry,before))
        self.assertEqual(start["skipped"],3)
        self.assertEqual(frame["feature"]["kind"],"instance")
        self.assertEqual(start["meshes"],build(Project(**base))["meshes"])
        self.assertEqual({**start["meshes"],frame["feature"]["key"]:frame["mesh"]},build(Project(xml=updated,files=base["files"]))["meshes"])

    def test_live_plan_retracts_failed_attempt_before_retry(self):
        source=example()["xml"]
        answer=json.dumps({"spec":"1.0","action":"set_parameters","values":{"D":"32"},"message":"已更新"})
        fix=json.dumps({"spec":"1.0","action":"clarify","message":"请确认轴孔尺寸"})
        def bad_geometry(*args):
            yield {"type":"begin"}
            yield {"type":"feature"}
            raise ValueError("bad intermediate")
        with patch("backend.providers.inference",side_effect=[answer,fix]):
            gen=proposal_events(Provider("openai","http://localhost","fixture",""),source,{},"改尺寸",{},{"instances":[],"parameters":[]},bad_geometry)
            self.assertEqual([next(gen)["type"] for _ in range(3)],["begin","feature","retry"])
            with self.assertRaises(StopIteration) as done:
                next(gen)
            self.assertEqual(done.exception.value,(source,"请确认轴孔尺寸",{}))
