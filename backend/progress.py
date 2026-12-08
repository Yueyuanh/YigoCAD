"""Public provider events for the workbench activity log."""
import json
import re
import time

from fastapi import HTTPException


def activity(key,title,detail=""):
    return {"type":"activity","key":key,"title":title,"detail":detail}


def plan_event(answer):
    """Read only the public, leading plan once its complete JSON array is available."""
    prefix=re.match(r'^\s*(?:```(?:json)?\s*)?\{\s*"plan"\s*:\s*',answer)
    if not prefix:
        return None
    try:
        steps,_=json.JSONDecoder().raw_decode(answer[prefix.end():])
    except ValueError:
        return None
    if not isinstance(steps,list) or not 1<=len(steps)<=4:
        return None
    if not all(isinstance(s,str) and 0<len(s.strip())<=200 for s in steps):
        return None
    return activity("plan","拟执行的建模步骤","\n".join(f"{i}. {s.strip()}" for i,s in enumerate(steps,1)))


def responses_text(data):
    if data.get("status") in ("failed","cancelled","incomplete"):
        raise HTTPException(502,"Responses 生成未完成，请检查模型状态或输出额度")
    return "".join(part["text"] for item in data["output"] if item.get("type")=="message"
                   for part in item.get("content",[]) if part.get("type")=="output_text")


def public_summaries(response):
    for index,item in enumerate(response.get("output",[])):
        if item.get("type")=="reasoning":
            for j,part in enumerate(item.get("summary",[])):
                if part.get("type")=="summary_text" and part.get("text"):
                    key=f"summary-{item.get('id',index)}-{j}"
                    yield activity(key,"模型推理摘要",part["text"][:4000])


def sse_data(response):
    fields=[]
    received=0
    for raw in response:
        received+=len(raw)
        if received>16_000_000:
            raise HTTPException(502,"模型数据流超出大小限制")
        line=raw.decode("utf-8").rstrip("\r\n")
        if line.startswith("data:"):
            fields.append(line[5:].lstrip(" "))
        if not line and fields:
            yield "\n".join(fields)
            fields.clear()
    if fields:
        yield "\n".join(fields)


def model_stream(response,protocol):
    chunks=[]
    plan_prefix=""
    plan_pending=True
    summaries={}
    count=0
    last_notice=None
    completed=False
    for payload in sse_data(response):
        if payload=="[DONE]":
            break
        event=json.loads(payload)
        kind=event.get("type")
        delta=""
        if kind in ("error","response.failed","response.incomplete") or event.get("error"):
            raise HTTPException(502,"模型服务返回失败或未完成事件")
        if protocol=="responses":
            if kind=="response.created":
                yield activity("accepted","模型服务已创建响应")
            elif kind=="response.output_item.added" and event.get("item",{}).get("type")=="reasoning":
                yield activity("reasoning","模型已进入推理阶段")
            elif kind in ("response.reasoning_summary_text.delta","response.reasoning_summary_text.done"):
                key=f"summary-{event.get('item_id',event.get('output_index',0))}-{event.get('summary_index',0)}"
                summaries[key]=(event.get("text") or (summaries.get(key,"")+event.get("delta","")))[:4000]
                if summaries[key]:
                    yield activity(key,"模型推理摘要",summaries[key])
            elif kind=="response.output_text.delta":
                delta=event["delta"]
            elif kind=="response.completed":
                result=event["response"]
                yield from public_summaries(result)
                return responses_text(result) if result.get("output") else "".join(chunks)
        elif protocol=="openai":
            for choice in event.get("choices",[]):
                if choice.get("index",0)==0:
                    delta=choice.get("delta",{}).get("content") or ""
                    completed=completed or choice.get("finish_reason")=="stop"
        else:
            if kind=="message_start":
                yield activity("accepted","模型服务已创建消息")
            elif kind=="content_block_delta" and event.get("delta",{}).get("type")=="text_delta":
                delta=event["delta"]["text"]
            elif kind=="message_stop":
                return "".join(chunks)
        if delta:
            chunks.append(delta)
            count+=len(delta)
            if plan_pending:
                plan_prefix+=delta[:4096-len(plan_prefix)]
                plan=plan_event(plan_prefix)
                if plan:
                    yield plan
                plan_pending=not plan and len(plan_prefix)<4096
            now=time.monotonic()
            if last_notice is None or now-last_notice>=.35:
                yield activity("output","正在接收建模方案",f"已收到 {count} 个输出字符")
                last_notice=now
    if protocol=="openai" and completed:
        return "".join(chunks)
    raise HTTPException(502,"模型流在完成事件之前结束，请重试")
