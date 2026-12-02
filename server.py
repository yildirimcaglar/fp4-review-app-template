"""The web server for the review app. Given. You should not need to change it.

    uvicorn server:app --port 8000

It shows the cases from engine.py, runs your agents in the background, sends their activity to the
page as it happens, and passes the reviewer's decisions to your agents.
"""
import asyncio
import copy
import json
import os
import re
import threading
import time
from datetime import datetime, timezone

from dotenv import load_dotenv

load_dotenv()

from fastapi import FastAPI, Header, HTTPException, Query
from fastapi.responses import FileResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

import engine
import storage

HERE = os.path.dirname(os.path.abspath(__file__))

# WORKSPACES=1 gives each browser its own copy of the queue and the past decisions. Use it for a
# public demo. Without it, every reviewer shares one queue.
WORKSPACES = os.getenv("WORKSPACES") == "1"
# A limit on how many cases can be run each day, to protect your model key.
MAX_RUNS_PER_DAY = int(os.getenv("MAX_RUNS_PER_DAY", "200"))

app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
lock = threading.RLock()
live = {}       # (workspace, case id) -> the record of a run that is in progress


def now():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


class Run:
    """One run of one case. The server passes it to your functions in engine.py."""

    def __init__(self, workspace, case_id, record):
        self.workspace = workspace      # whose past decisions to use: "main", unless WORKSPACES=1
        self.case_id = case_id
        self.thread_id = f"{workspace}:{case_id}:{record['attempt']}"
        self._record = record

    def emit(self, agent, text, kind="step", detail=""):
        """Show one line of activity on the page. kind is "step", "tool", or "finding"."""
        with lock:
            self._record["events"].append({"time": now(), "agent": agent, "kind": kind, "text": str(text)[:1000],
                                           "detail": str(detail)[:4000]})


def workspace_id(value):
    if not WORKSPACES:
        return "main"
    if not re.fullmatch(r"[0-9a-f]{32}", value or ""):
        raise HTTPException(400, "Reload the page and try again.")
    return value


def record_for(workspace, case_id, saved=None):
    """The saved record of a case. A run that was in progress when the app stopped is marked stopped. saved is
    the record from the database, if the caller already has it."""
    with lock:
        if (workspace, case_id) in live:
            return copy.deepcopy(live[(workspace, case_id)])
    record = saved if saved is not None else storage.get("case", f"{workspace}/{case_id}")
    if record is None:
        return {"status": "new", "attempt": 0, "events": [], "result": None, "history": []}
    record = copy.deepcopy(record)
    if record["status"] == "running":
        record.update(status="failed", error="The app stopped while the agents were working.")
    return record


def find_case(case_id):
    case = next((c for c in engine.load_cases() if c["id"] == case_id), None)
    if case is None:
        raise HTTPException(404, "There is no case with this id.")
    return case


def work(workspace, case_id, record, step, *args):
    """Run one step of engine.py in a thread, and save what happened. The caller has already put the
    record in live, so nobody else can start the same case."""
    storage.put("case", f"{workspace}/{case_id}", copy.deepcopy(record))

    def target():
        try:
            result = step(Run(workspace, case_id, record), *args)
            changes = {"status": result["status"], "result": result, "error": ""}
            if result["status"] == "closed":
                changes["history"] = record["history"] + [{"time": now(), "text": result.get("outcome", "Closed.")}]
        except Exception as e:
            print(f"{case_id}: {type(e).__name__}: {e}")
            changes = {"status": "failed", "error": f"{type(e).__name__}: {str(e)[:300]}"}
        with lock:
            record.update(changes)
            storage.put("case", f"{workspace}/{case_id}", copy.deepcopy(record))
            live.pop((workspace, case_id), None)

    threading.Thread(target=target, daemon=True).start()


def count_run():
    """Count a run toward today's limit, or refuse it."""
    today = now()[:10]
    with lock:
        used = (storage.get("runs", today) or {"count": 0})["count"]
        if used >= MAX_RUNS_PER_DAY:
            raise HTTPException(429, "This app has reached its limit for today. Try again tomorrow.")
        storage.put("runs", today, {"count": used + 1})


class Decision(BaseModel):
    request_id: str = Field(max_length=200)
    approved: bool
    outcome: str = Field(default="", max_length=40)
    reason: str = Field(default="", max_length=2000)


@app.get("/api/config")
def config():
    return {**engine.CONFIG, "workspaces": WORKSPACES}


@app.get("/api/cases")
def cases(x_workspace: str = Header(default="")):
    """Every case with its status, for the queue. The saved records come from the database in one query."""
    workspace = workspace_id(x_workspace)
    saved = storage.get_all("case", f"{workspace}/")
    rows = []
    for case in engine.load_cases():
        record = record_for(workspace, case["id"], saved.get(f"{workspace}/{case['id']}"))
        result = record["result"] or {}
        rows.append({"id": case["id"], "title": case["title"], "subtitle": case.get("subtitle", ""),
                     "status": record["status"], "verdict": result.get("final_verdict") or result.get("verdict", ""),
                     "updated": record["history"][-1]["time"] if record["history"] else ""})
    return rows


@app.get("/api/cases/{case_id}")
def case_detail(case_id: str, x_workspace: str = Header(default="")):
    return {"case": find_case(case_id), "record": record_for(workspace_id(x_workspace), case_id)}


@app.post("/api/cases/{case_id}/run", status_code=202)
def run_case(case_id: str, x_workspace: str = Header(default="")):
    workspace = workspace_id(x_workspace)
    find_case(case_id)
    with lock:
        old = record_for(workspace, case_id)
        if old["status"] not in ("new", "failed"):
            raise HTTPException(409, "This case has already been started.")
        count_run()
        record = {"status": "running", "attempt": old["attempt"] + 1, "events": [], "result": None, "error": "",
                  "history": old["history"] + [{"time": now(), "text": "The agents started reviewing the case."}]}
        live[(workspace, case_id)] = record
    work(workspace, case_id, record, engine.run)
    return {"started": True}


@app.post("/api/cases/{case_id}/decision", status_code=202)
def decide(case_id: str, decision: Decision, x_workspace: str = Header(default="")):
    workspace = workspace_id(x_workspace)
    find_case(case_id)
    if not decision.approved:
        if not decision.reason.strip():
            raise HTTPException(400, "Write the reason for your decision. The agents will use it in later cases.")
        if decision.outcome not in {o["id"] for o in engine.CONFIG["outcomes"]}:
            raise HTTPException(400, "Choose the correct outcome.")
    with lock:
        record = record_for(workspace, case_id)
        # the answer only counts for the request that was on the reviewer's screen
        if record["status"] != "needs_review" or record["result"]["request_id"] != decision.request_id:
            raise HTTPException(409, "This request was already answered. The page will show the latest version.")
        if decision.approved and not record["result"].get("action"):
            raise HTTPException(400, "There is no action to approve. Choose the correct outcome.")
        label = next((o["label"] for o in engine.CONFIG["outcomes"] if o["id"] == decision.outcome), "")
        text = ("The reviewer approved: " + record["result"]["action"]) if decision.approved else \
            f"The reviewer decided: {label}. Reason: {decision.reason.strip()}"
        record.update(status="running", history=record["history"] + [{"time": now(), "text": text}])
        live[(workspace, case_id)] = record
    work(workspace, case_id, record, engine.resume, decision.model_dump())
    return {"accepted": True}


@app.get("/api/cases/{case_id}/stream")
async def stream(case_id: str, workspace: str = Query(default=""), after: int = 0):
    """Send the activity to the page as it happens (server-sent events)."""
    workspace = workspace_id(workspace)
    find_case(case_id)

    async def events():
        sent, last = after, time.time()
        while True:
            record = await asyncio.to_thread(record_for, workspace, case_id)
            for event in record["events"][sent:]:
                sent += 1
                last = time.time()
                yield f"data: {json.dumps(event)}\n\n"
            if record["status"] != "running":
                yield "event: done\ndata: {}\n\n"
                return
            if time.time() - last > 15:
                last = time.time()
                yield ": still working\n\n"
            await asyncio.sleep(0.4)

    return StreamingResponse(events(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


@app.get("/api/past-decisions")
def past_decisions(x_workspace: str = Header(default="")):
    return engine.past_decisions(workspace_id(x_workspace))


@app.get("/")
def page():
    return FileResponse(os.path.join(HERE, "static", "index.html"))


app.mount("/static", StaticFiles(directory=os.path.join(HERE, "static")), name="static")
