"""Emit one verified mesh and its source XML together for every placed feature."""
import json

from .model import compile_model


def describe(source, files):
    events=[]
    model,_=compile_model(source,files,trace=events)
    events.sort(key=lambda e:(e["stage"],e["order"]))
    return model,events


def frames(source, files, geometry, previous=()):
    model,events=describe(source,files)
    first=0
    for old,new in zip(previous,events):
        if old!=new:
            break
        first+=1
    if first==len(events):
        first=0
    parts={}
    def apply(event):
        part=parts.setdefault(event["key"],{})
        part.update(event["chunks"])
    def mesh(event):
        part=parts[event["key"]]
        code=[line for i in sorted(part) for line in part[i]]+event["pose"]
        return json.loads(geometry("\n".join(code),"mesh"))[event["key"]]
    last={}
    for event in events[:first]:
        apply(event)
        last[event["key"]]=event
    seed={key:mesh(event) for key,event in last.items()}
    yield dict(type="begin",model=model,meshes=seed,skipped=first,total=len(events),stage=events[first-1]["stage"] if first else 0)
    for index,event in enumerate(events[first:],first+1):
        apply(event)
        yield dict(type="feature",index=index,mesh=mesh(event),
                   feature=dict(ordinal=event["order"][1],**{k:event[k] for k in ("key","name","stage","ref","part","kind","xml")}))
