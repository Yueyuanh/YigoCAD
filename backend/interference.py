"""Static assembly interference at the positions defined by project XML."""
import json
from .kernel import geometry
from .model import compile_model


def check_interference(source, files):
    model,code=compile_model(source,files)
    if code:
        report=json.loads(geometry(code,"interference"))
    else:
        report=dict(instances=0,pairs=0,candidates=0,collisions=[],unknown=[],volume_threshold_mm3=1e-6)
    report["names"]={p["key"]:p["name"] for p in model["instances"]}
    report["collisions"].sort(key=lambda pair:pair["volume_mm3"],reverse=True)
    return report


def summary(report):
    names=report["names"]
    lines=[f"当前装配位姿 · {report['instances']} 个实例，{report['pairs']} 对组合，"
           f"{len(report['collisions'])} 对体积干涉，{len(report['unknown'])} 对未能判定。"]
    for item in report["collisions"][:12]:
        a,b=item["a"],item["b"]
        lines.append(f"{names[a]} ({a}) × {names[b]} ({b}) · {item['volume_mm3']:.6g} mm³")
    if len(report["collisions"])>12:
        lines.append("上列为交叠体积最大的 12 对。")
    return "\n".join(lines)
