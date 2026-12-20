"""Disposable HTTP hosts. The test owns virtual time and never starts a real command."""
from contextlib import ExitStack, closing
from datetime import datetime, timezone
from threading import Thread
from types import SimpleNamespace

from omq import digest
from omq import LEASE_SECONDS, LOOPBACK, MINUTE, POLL_SECONDS, TIMEOUT
from omq.api import Api
from omq.client import call, supervisor
from omq.config import guard, initialize, load, private_write
from omq.engine import Engine
from omq.httpd import Handler, Server
from omq.leases import receipt
from omq.mcp import RPC_VERSION, VERSIONS
from omq.store import Store

START = int(datetime(2026, 3, 3, 9, tzinfo=timezone.utc).timestamp())


class ManualServer(Server):
    def service_actions(self):
        # The scenario steps the engine. A real-time HTTP poll must never advance it.
        pass


def _unexpected_stop(_):
    raise AssertionError("This scenario must never stop an OS process")


def _project(home, kinds):
    recipes = {name: dict(type=name, cwd=str(home), argv=["simulated", name]) for name in kinds}
    return dict(version=1, require_dispatch=True, require_priority=True, require_estimate=True,
                types=kinds, recipes=recipes)


class Host:
    def __init__(self, stack, home, capacity, projects, samples=None):
        self.home = home
        self.clock = SimpleNamespace(now=START, mono=0, boot="demo")
        self.tasks = {}
        self.samples = samples or {}
        self.agents = {}
        self.generation = 0
        self.resources = ExitStack()
        stack.callback(self.resources.close)
        config = initialize(home, *capacity, port=0)
        config["projects"] = {name: _project(home, types) for name, types in projects.items()}
        for principal in config["principals"].values():
            principal["projects"] = list(projects)
        private_write(home / "policy.json", config)
        self.restart()

    def restart(self):
        self.resources.close()
        self.generation += 1
        self.resources.enter_context(guard(self.home))
        store = self.resources.enter_context(closing(Store(self.home)))
        config = load(self.home)
        self.engine = Engine(self.home, config, store, clock=lambda: self.clock, launch=self._launch,
                             observe=self._sample, members=lambda *_: [], stop=_unexpected_stop)
        server = self.resources.enter_context(ManualServer((LOOPBACK, 0), Handler))
        server.api = Api(self.engine, f"{self.home.name}-{self.generation}")
        private_write(self.home / "runtime.json", dict(port=server.server_port, instance=server.api.instance,
                                                      machine=config["machine"], machines={}))
        thread = Thread(target=server.serve_forever, args=(POLL_SECONDS,), daemon=True)
        thread.start()
        self.resources.callback(thread.join, TIMEOUT)
        self.resources.callback(server.shutdown)
        self.step()

    def _sample(self, config, _owned):
        # Capacity is synthetic. Do not copy the presenter's machine measurements.
        capacity = config["capacity"]
        readings = [self.samples.get(task["payload"]["argv"][1], (0, 0)) for task in self.tasks.values()]
        usage = sum(cpu for cpu, _ in readings)
        free = capacity["mem_gb"] - sum(ram for _, ram in readings)
        return dict(free_ram_gb=free, cpu={"logical": capacity["cores"], "usage": usage},
                    human_active=False, competing_pids=[])

    def _launch(self, task):
        ticket = task["ticket"]
        if task["payload"]["argv"][0] != "simulated" or ticket in self.tasks:
            raise AssertionError("Unexpected launch")
        self.tasks[ticket] = task
        supervisor(self.home, task, "start", pid=ticket, born=self.clock.now)
        return SimpleNamespace(poll=lambda: None if ticket in self.tasks else 0)

    def finish(self, ticket):
        task = self.tasks.pop(ticket)
        result = receipt(task["token"], task["generation"], 0, self.clock.now)
        supervisor(self.home, task, "release", receipt=result)
        self.step()

    def step(self):
        call(self.home, "panel", "/api/inventory", dict(active=list(self.agents.values()), ended=[]))
        before = set(self.tasks)
        self.engine.step()
        if before != set(self.tasks):
            self.engine.step()  # Collect the first device sample after launch.

    def advance(self, minute):
        target = START + minute * MINUTE
        if target < self.clock.now:
            raise ValueError("The demo clock cannot go backwards")
        while self.clock.now < target:
            delta = min(LEASE_SECONDS // 2, target - self.clock.now)
            self.clock.now += delta
            self.clock.mono += delta
            for ticket, task in self.tasks.items():
                self.engine.signal(ticket, digest(task["token"]), "heartbeat",
                                   dict(generation=task["generation"], serial=self.clock.mono))
        self.step()

    def authorize(self, name, project):
        dispatch = f"ctx_{name}"
        call(self.home, "owner", "/v1/agents", dict(name=name, project=project, dispatch=dispatch))
        self.agents[name] = dispatch
        if "queue_submit" not in self.tools(name):
            raise AssertionError("MCP grant missing")

    def snapshot(self):
        return call(self.home, "panel", "/api/snapshot")

    def _rpc(self, actor, method, **params):
        body = dict(jsonrpc=RPC_VERSION, id=1, method=method, params=params)
        reply = call(self.home, actor, "/mcp", body)
        if "error" in reply:
            raise AssertionError(f"{method} failed for {actor}: {reply['error']}")
        return reply["result"]

    def tools(self, actor):
        self._rpc(actor, "initialize", protocolVersion=VERSIONS[0], capabilities={},
                  clientInfo=dict(name="demo", version="1"))
        call(self.home, actor, "/mcp", dict(jsonrpc=RPC_VERSION, method="notifications/initialized"))
        return {tool["name"] for tool in self._rpc(actor, "tools/list")["tools"]}

    def try_tool(self, actor, method, **args):
        return self._rpc(actor, "tools/call", name="queue_" + method, arguments=args)

    def invoke(self, actor, method, **args):
        result = self.try_tool(actor, method, **args)
        if result["isError"]:
            raise AssertionError(f"{method} failed for {actor}: {result['content']}")
        return result["structuredContent"]

    def change(self, actor, method, **args):
        status = self.invoke(actor, "snapshot")["status"]
        data = dict(machine=status["machine"], instance=status["instance"], **args)
        if "ticket" in args:
            job = self.invoke(actor, "job", ticket=args["ticket"])
            data["revision"] = job["version"]
        if method == "set_mode":
            data.update(revision=status["revision"], previous=status["mode"])
        return self.invoke(actor, method, **data)

    def submit(self, agent, project, recipe, name, description, minutes, **extra):
        result = self.change(agent, "submit", key=recipe, project=project, recipe=recipe, name=name,
                             description=description, priority=0, estimate=minutes * MINUTE,
                             uncertainty="20%", **extra)
        return result["ticket"]
