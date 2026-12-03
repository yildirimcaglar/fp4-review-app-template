# Review app template

A web app for your final project. A reviewer works through a queue of cases, watches your agents work, checks their evidence, and approves their action or chooses a different outcome. The Verity example app uses the same template.

The queue, with a status for each case:

![The queue of cases](docs/queue.png)

A case waiting for a reviewer, with the evidence, the agents' activity, and the reviewer's decision form:

![A case page waiting for the reviewer's decision](docs/case.png)

You don't have to use this template. If you do, connect your own agents and adapt the app to your domain. You are graded on what your app does, and not on the template.

## Try it

```bash
uv pip install -r requirements.txt
uvicorn server:app --port 8000
```

Open http://localhost:8000. The demo checks posts on a campus bulletin board, without agents or a model. Try these steps to see how a reviewer's decision changes a later case:

1. Review **Essay help**. The demo can't decide, so it asks you. Choose **No violation**, and give a reason.
2. Review **Lab report help**. It is a similar post. The demo now uses your decision and closes the case without asking.

Your agents need to do this too: use what the reviewer decided in later, similar cases.

## What is in it

```
engine.py       connects your agents to the app. Replace this file.
server.py       the web server. You should not need to change it.
storage.py      saves the queue in Postgres, or in memory while you test.
static/         the page. Change style.css for the look, and index.html and app.js for the layout.
render.yaml     the settings for Render
```

## Connect your agents

Replace what is inside these five parts of `engine.py`, and keep their names:

| Part | What it does |
|---|---|
| `CONFIG` | The app's text, your tiers and rules, and the outcomes a reviewer can choose |
| `load_cases()` | Returns your cases. Each has an `id`, a `title`, a `subtitle`, and `fields`, a list of `{"label", "value"}` |
| `run(run)` | Starts your agents on a case, and returns a result |
| `resume(run, decision)` | Gives your agents the reviewer's decision, and returns the final result |
| `past_decisions(workspace)` | Returns the decisions in your precedent store, newest first |

In `CONFIG`:

- A tier has an `id`, a `name`, and a `level` from 1 to 4, which sets its color.
- `rules` is a dictionary from each rule id to its `tier`, `title`, and `text`.
- An outcome has an `id` and a `label`. Its id is `"none"` or one of your rule ids.
- `agents` is optional. It lists your agents' names, as you pass them to `run.emit`, in the order they usually work. While a case runs, the page shows each agent as done, working, waiting, or not called, with a field of dots that clears as they finish. Without `agents`, the page lists the agents as they appear in the activity.

The server passes `run` to `run()` and `resume()`. It has:

- `run.case_id`: the case to review
- `run.thread_id`: use this as your LangGraph `thread_id`. It stays the same after a restart.
- `run.workspace`: whose past decisions to use. Put it in your store's namespace. It is `"main"`, unless `WORKSPACES=1`.
- `run.emit(agent, text, kind, detail)`: shows one line of agent activity. `kind` is `"step"`, `"tool"`, or `"finding"`. `detail` is optional.

The reviewer's `decision` is a dictionary:

- If they approved the action: `{"approved": True, ...}`
- If they chose a different outcome: `{"approved": False, "outcome": "R3.1", "reason": "..."}`. The outcome can also be `"none"`.

### The result

`run()` and `resume()` both return a dictionary:

| Key | Value |
|---|---|
| `status` | `"needs_review"` if a person must decide, or `"closed"` |
| `request_id` | The interrupt's id, or `""` when the case is closed. The server uses it to check that the reviewer is answering the request on their screen |
| `verdict` | A tier id, `"none"`, or `"unclear"` |
| `rules` | A list of the rule ids that were broken |
| `summary` | One or two sentences about the decision |
| `confidence` | `"low"`, `"medium"`, or `"high"` |
| `action` | The proposed action. Use `""` if there is none, and the reviewer will only be asked to choose an outcome |
| `why_review` | Why a person has to decide |
| `findings` | A list. Each has an `agent`, `rule`, `status` (`"broken"`, `"unclear"`, or `"not_broken"`), `evidence`, `quote`, and `source`. `quote` and `source` can be `""`. A quote that matches the case text exactly is highlighted |
| `precedents` | The past decisions the agents used. Use the same format as `past_decisions()` |
| `outcome` | What happened. Add it when the case is closed |
| `final_verdict` | The verdict after the reviewer's decision. Add it when the case is closed |

A past decision has a `title`, `rule` (or `"none"` if no rule was broken or unclear), `outcome` (the rule id if it was broken, or `"none"`), `reason`, `decided_by`, and `changed`. `changed` is `True` if the reviewer changed what the agents proposed.

### With LangGraph

Suppose your graph keeps its result in `state["result"]` and asks the reviewer with `interrupt()`. These functions connect it to the app:

```python
from langgraph.types import Command


def advance(run, value):
    """Run the graph until it finishes or asks for a decision."""
    settings = {"configurable": {"thread_id": run.thread_id, "workspace": run.workspace}}
    for event in graph.stream(value, settings, stream_mode="custom"):
        run.emit(**event)
    state = graph.get_state(settings)
    result = state.values["result"]
    if state.interrupts:
        return {**result, "status": "needs_review", "request_id": state.interrupts[0].id}
    return {**result, "status": "closed", "request_id": ""}


def run(run):
    return advance(run, {"case_id": run.case_id})


def resume(run, decision):
    return advance(run, Command(resume=decision))
```

To show activity on the page, call this inside a node. Each key must be an argument of `run.emit`:

```python
from langgraph.config import get_stream_writer

get_stream_writer()({"agent": "Claim Verifier", "text": "verify_claim(...)", "kind": "tool", "detail": result})
```

In the node that calls `interrupt()`:

- **The result must already be in the state,** so that the page can show it. Save it in an earlier node.
- **Act after `interrupt()`,** because the node starts again from its first line when it is resumed.
- **Save the reviewer's decision in your store,** and look it up in later cases.

For the deployed app, compile the graph with `PostgresSaver` and `PostgresStore`, as in W11a.2 and W11b.1. Otherwise, a restart loses the cases that are waiting and your past decisions. If your graph is async, use your own event loop inside these functions, because the server calls them in a thread.

## Deploy it

1. Add the packages your agents need to `requirements.txt`, and their keys to `render.yaml`.
2. Push your code to GitHub. Check that `.env` is not in the repository.
3. In Render, choose **New +** > **Blueprint**, pick your repository, and enter your keys and `DATABASE_URL`. For Supabase, use the pooler connection string.
4. Test your app. Restart it on Render while a case is waiting for a decision, and check that the case is still waiting.

The server runs your agents in its own process, so use one instance of the app and one worker. This is the default on Render.

If the app stops while your agents are working, the case is marked **Stopped**, and **Start again** runs it from the beginning on a new thread. If your write tool may already have run, make sure that it is safe to run again.

Anyone with your URL can run cases with your key and make decisions. `MAX_RUNS_PER_DAY` limits how many cases can be run each day. If you add a login, give the course staff test credentials separately.

## Adapt it to your domain

- **Show reviewers what they need to decide.** For example, show a dependency's license next to the license policy, or a claim next to its source.
- **Make the serious decisions easy to see.** A reviewer should not have to search for the reason they were asked.
- **Show everything from a case as text.** `app.js` uses `textContent`, so a case can't add links or buttons to the page. Keep this if you change the page, and don't use `innerHTML` for text from a case or a model.
- **Keep it usable.** Check the page with a keyboard, on a phone, and in dark mode.

## Credits

The display of the agents' progress is based on an idea from Group 3's FP3 app.
