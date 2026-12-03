"""Connects your agents to the review app. This is the file you replace.

This version is a demo about posts on a campus bulletin board. It has no agents and no model. It uses
simple rules and short pauses, so you can try the app before you connect your own system. Keep the
names below, and replace what they do:

    CONFIG                      the app's text, your tiers and rules, and the possible outcomes
    load_cases()                your cases
    run(run)                    starts your agents on a case
    resume(run, decision)       gives your agents the reviewer's decision
    past_decisions(workspace)   your precedent store, for the Past decisions page

README.md describes each one, and shows how to connect a LangGraph graph.
"""
import time
import uuid

RULES = {
    "R1.1": {"tier": "T1", "title": "Contact", "text": "A post must say how to contact the person who wrote it."},
    "R2.1": {"tier": "T2", "title": "Prices", "text": "A post that sells something must give the full price, including any fees."},
    "R3.1": {"tier": "T3", "title": "Coursework", "text": "A post must not offer to do graded coursework for someone else. Tutoring is allowed."},
}

CONFIG = {
    "title": "Campus Bulletin Review",
    "intro": "Agents check each post against the bulletin board policy. You decide the serious and unclear cases.",
    "item": "post",
    "tiers": [{"id": "T1", "name": "Missing information", "level": 1},
              {"id": "T2", "name": "Misleading", "level": 2},
              {"id": "T3", "name": "Not allowed", "level": 3}],
    "rules": RULES,
    "outcomes": [{"id": "none", "label": "No violation"}] +
                [{"id": r, "label": f"{r} {RULES[r]['title']}"} for r in RULES],
    "agents": ["Supervisor", "Post Checker", "Adjudicator"],     # optional: the agents, in the order they usually work
}

ACTIONS = {"T1": "Ask the author to fix the post", "T2": "Hide the post until it is fixed", "T3": "Remove the post"}

CASES = [
    {"id": "b-1", "title": "Bike for sale", "subtitle": "For sale",
     "fields": [{"label": "Post", "value": "Blue road bike, barely used. $120, no other fees. Email bikes@campus.example."}]},
    {"id": "b-2", "title": "Study group", "subtitle": "Groups",
     "fields": [{"label": "Post", "value": "Join our weekly statistics study group in the library, Tuesdays at 6."}]},
    {"id": "b-3", "title": "Essay help", "subtitle": "Services",
     "fields": [{"label": "Post", "value": "Stuck on an essay? I will edit your draft line by line. Email edits@campus.example."}]},
    {"id": "b-4", "title": "Lab report help", "subtitle": "Services",
     "fields": [{"label": "Post", "value": "I will edit your draft lab report line by line. Email labs@campus.example."}]},
]

DECISIONS = {}      # workspace -> past decisions. Use your precedent store instead.
WAITING = {}        # thread id -> the result waiting for the reviewer. Use your checkpointer instead.


def load_cases():
    """Every case, in the order they appear in the queue."""
    return CASES


def run(run):
    """Review one case. Return a result that is either closed or waiting for the reviewer."""
    case = next(c for c in CASES if c["id"] == run.case_id)
    text = case["fields"][0]["value"]

    run.emit("Supervisor", "Chose the Post Checker for this post.")
    time.sleep(1)
    run.emit("Post Checker", "read_post", kind="tool", detail=text)
    time.sleep(1)

    findings, precedents = [], []
    if "Email" not in text:
        findings.append({"agent": "Post Checker", "rule": "R1.1", "status": "broken", "quote": "",
                         "evidence": "The post has no contact information.", "source": ""})
    if "edit your draft" in text:
        precedents = [d for d in past_decisions(run.workspace) if d["rule"] == "R3.1"]
        status = "unclear"
        if precedents:
            status = "not_broken" if precedents[0]["outcome"] == "none" else "broken"
        findings.append({"agent": "Post Checker", "rule": "R3.1", "status": status, "quote": "edit your draft line by line",
                         "evidence": "Editing a draft could be tutoring, or it could be doing part of the work.", "source": ""})
    for f in findings:
        run.emit(f["agent"], f"{f['rule']}: {f['status'].replace('_', ' ')}", kind="finding", detail=f["evidence"])
        time.sleep(0.6)

    broken = sorted(f["rule"] for f in findings if f["status"] == "broken")
    unclear = [f for f in findings if f["status"] == "unclear"]
    verdict = "unclear" if unclear else RULES[broken[-1]]["tier"] if broken else "none"
    result = {"status": "closed", "request_id": uuid.uuid4().hex, "verdict": verdict, "rules": broken,
              "summary": "The evidence does not settle this case." if unclear else
                         "The post breaks a rule." if broken else "The post does not break any rules.",
              "confidence": "low" if unclear else "high", "action": ACTIONS.get(verdict, ""),
              "why_review": "", "findings": findings, "precedents": precedents,
              "outcome": f"{ACTIONS[verdict]}." if verdict in ACTIONS else "Closed with no action."}
    run.emit("Adjudicator", result["summary"], kind="finding")
    if verdict == "unclear" or verdict == "T3":
        result.update(status="needs_review", why_review="This case is unclear." if unclear else
                      "Every T3 action needs a reviewer.", outcome="")
        WAITING[run.thread_id] = result
    return result


def resume(run, decision):
    """Continue after the reviewer's decision, and return the final result."""
    result = WAITING.pop(run.thread_id)
    case = next(c for c in CASES if c["id"] == run.case_id)
    if decision["approved"]:
        result["outcome"] = f"{result['action']}."
        result["final_verdict"] = result["verdict"]
    else:
        rule = decision["outcome"]
        result["final_verdict"] = "none" if rule == "none" else RULES[rule]["tier"]
        result["outcome"] = "Closed with no action." if rule == "none" else f"{ACTIONS[result['final_verdict']]}."
        DECISIONS.setdefault(run.workspace, []).insert(0, {
            "title": case["title"], "rule": "R3.1", "outcome": rule, "reason": decision["reason"],
            "decided_by": "Reviewer", "changed": result["verdict"] != "unclear" and [rule] != result["rules"]})
        run.emit("Precedent store", "Saved the reviewer's decision for later cases.")
    return {**result, "status": "closed"}


def past_decisions(workspace):
    """The decisions your agents can use, newest first."""
    return DECISIONS.get(workspace, [])
