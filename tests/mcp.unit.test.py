from unittest import TestCase
from omq import digest
from omq import Fault
from omq.api import Api
from omq.config import read
from omq.mcp import rpc, methods, VERSIONS, INVALID, NOT_SUPPORTED, malformed
from support import actor, service, request


class MachineTools(TestCase):
    def setUp(self):
        self.engine = service(self)
        self.api = Api(self.engine,"server")
        self.config = self.engine.config
        self.project = self.config["projects"]["local"]
        self.project["recipes"] = {"test":request(type="job",argv=["private","token"])}
        self.host = dict(machine=self.config["machine"], instance="server")

    def send(self, method, params=None, client="agent"):
        token = digest(read(self.engine.home / (client+".json"))["token"])
        return rpc(self.api,token,dict(jsonrpc="2.0",id=4,method=method,params=params or {}))

    def tool(self, name, args=None, who="agent"):
        reply = self.send("tools/call", dict(name="queue_"+name,arguments=args or {}), who)
        return reply["result"]

    def test_handshake_schema_and_refuse_unknown_methods(self):
        self.assertEqual(self.send("initialize",dict(protocolVersion=VERSIONS[-1]))["result"]["protocolVersion"],VERSIONS[-1])
        init = self.send("initialize",dict(protocolVersion="future"))["result"]
        self.assertIn("tools",init["capabilities"])
        self.assertEqual(init["protocolVersion"],VERSIONS[0])
        token = digest(read(self.engine.home / "agent.json")["token"])
        self.assertIsNone(rpc(self.api,token,dict(jsonrpc="2.0",method="notifications/initialized")))
        self.assertEqual(self.send("ping")["result"],{})
        self.assertEqual(self.send("unsupported")["error"]["code"],NOT_SUPPORTED)
        self.assertEqual(self.send("tools/call",{"name":"whatever"})["error"]["code"],INVALID)
        self.assertTrue(malformed({"id":[],"jsonrpc":"2.0","method":"ping"}))
        self.assertTrue(malformed({"jsonrpc":"1.0"}))
        self.assertIn("error",rpc(self.api,token,{}))
        self.assertIn("error",rpc(self.api,token,dict(jsonrpc="2.0",method="ping",params="bad",id=1)))
        tools = self.send("tools/list")["result"]["tools"]
        for item in tools:
            self.assertEqual(item["inputSchema"]["type"],"object")
            self.assertNotIn("argv",item["inputSchema"]["properties"])
            self.assertFalse(item["inputSchema"]["additionalProperties"])
        self.assertNotIn("queue_set_mode",methods(actor("agent")))
        self.assertNotIn("queue_submit",methods(actor("panel")))
        with self.assertRaises(Fault):
            rpc(self.api,"bad",{})

    def test_submit_explains_the_brief_and_rejects_bad_text_before_allocating_a_ticket(self):
        tool = next(t for t in self.send("tools/list")["result"]["tools"] if t["name"] == "queue_submit")
        shape = tool["inputSchema"]
        self.assertIn("5 sentences", tool["description"])
        for field in ("name", "description"):
            self.assertIn(field, shape["required"])
            prop = shape["properties"][field]
            self.assertTrue(prop["description"])
            self.assertTrue(prop["examples"][0])
            self.assertEqual(prop["minLength"], 1)
        self.assertEqual(shape["properties"]["name"]["maxLength"], 64)
        self.assertIn("5 sentences", shape["properties"]["description"]["description"])
        self.assertIn("estimate", shape["required"])
        seconds = shape["properties"]["estimate"]
        self.assertEqual(seconds["minimum"], 1)
        self.assertIn("seconds", seconds["description"])
        args = dict(self.host, key="brief", name="Check totals", recipe="test", priority=1, estimate=15)
        for invalid in ({}, {"description": " "}, {"description": "One. Two. Three. Four. Five. Six."}):
            reply = self.tool("submit", dict(args, **invalid))
            self.assertTrue(reply["isError"])
            self.assertIn("description", reply["content"][0]["text"].lower())
        args["description"] = "Compare totals."
        for invalid in (None, 0, False, -1, "20", 2.5):
            self.assertTrue(self.tool("submit", dict(args, estimate=invalid))["isError"])
        del args["estimate"]
        self.assertIn("estimate", self.tool("submit", args)["content"][0]["text"])
        self.assertFalse(self.tool("snapshot")["structuredContent"]["jobs"]["waiting"])

    def test_agent_marks_human_participation_independently_of_a_window(self):
        spec = dict(self.host, recipe="test", name="Run report", estimate=60, priority=1,
                    description="Inspect the totals.", window=True)
        for manual in (False, True):
            body = dict(spec, key=str(manual), manual=manual)
            result = self.tool("submit", body)["structuredContent"]
            self.assertEqual(result["manual"], manual)
            self.assertEqual(result["exclusive"], manual)
            self.assertTrue(result["window"])
            self.assertFalse(result["manual_override"])
        schema = next(t for t in self.send("tools/list")["result"]["tools"] if t["name"] == "queue_submit")
        self.assertIn("person", schema["inputSchema"]["properties"]["manual"]["description"])

    def test_agent_asks_for_light_work_or_explains_exclusive_access_and_lost_letters_get_no_ticket(self):
        props = next(t for t in self.send("tools/list")["result"]["tools"] if t["name"] == "queue_submit")["inputSchema"]["properties"]
        self.assertEqual(props["exclusive_reason"]["maxLength"], 240)
        self.assertIn("lowest CPU priority", props["light"]["description"])
        spec = dict(self.host, recipe="test", name="Run report", estimate=60, priority=1, description="Inspect the totals.")
        light = self.tool("submit", dict(spec, key="light", light=True))["structuredContent"]
        self.assertTrue(light["light"])
        alone = self.tool("submit", dict(spec, key="alone", exclusive_reason="Profiles every core."))["structuredContent"]
        self.assertEqual((alone["exclusive"], alone["exclusive_reason"]), (True, "Profiles every core."))
        for bad in (dict(name="Sprawd? r??nice"), dict(exclusive_reason="Ca?a maszyna")):
            reply = self.tool("submit", dict(spec, key="lost", **bad))
            self.assertTrue(reply["isError"])
            self.assertIn("Letters were lost", reply["content"][0]["text"])
        self.assertEqual(len(self.tool("snapshot")["structuredContent"]["jobs"]["waiting"]), 2)

    def test_agent_can_submit_revise_and_reset_uncertainty_with_an_owned_recipe(self):
        tools = {item["name"]: item for item in self.send("tools/list")["result"]["tools"]}
        for name in ("queue_submit", "queue_set_estimate"):
            self.assertIn("30%", tools[name]["inputSchema"]["properties"]["uncertainty"]["description"])
        spec = dict(self.host, key="x", recipe="test", name="Run report", estimate=120, priority=1,
                    description="List discrepancies.", uncertainty="30%")
        self.assertTrue(self.tool("submit", dict(spec, uncertainty="120%"))["isError"])
        self.assertEqual(self.tool("submit", spec)["structuredContent"]["initial_uncertainty_seconds"], 36)
        update = dict(self.host, ticket=1, revision=1, estimate_seconds=80, uncertainty="40s")
        self.assertEqual(self.tool("set_estimate", update)["structuredContent"]["uncertainty"], "40s")
        self.assertIsNone(self.tool("set_estimate", dict(update, revision=2, uncertainty=None))["structuredContent"]["uncertainty"])

    def test_submit_recipe_estimate_history_scope_and_no_raw_exec(self):
        initial = self.tool("snapshot")["structuredContent"]
        self.assertEqual(initial, self.api.request("/v1/snapshot", digest(read(self.engine.home / "agent.json")["token"])))
        self.assertEqual(initial["status"]["instance"],"server")
        self.assertEqual(initial["recipes"],{"local":{"test":"job"}})
        self.assertNotIn("private",str(initial))
        spec = dict(self.host,key="id",name="Check totals",recipe="test",estimate=15,priority=1,
                    description="Compare totals with the report. List any mismatches.")
        result = self.tool("submit",spec)["structuredContent"]
        self.assertEqual(result["ticket"],1)
        active = self.tool("snapshot")["structuredContent"]["jobs"]["waiting"][0]
        self.assertEqual((active["display_name"], active["description"]), (spec["name"], spec["description"]))
        self.assertEqual(self.tool("job", {"ticket": 1})["structuredContent"]["description"], spec["description"])
        self.assertTrue(self.tool("submit", dict(spec, description="A different task."))["isError"])
        self.assertEqual(self.tool("submit",spec)["structuredContent"]["ticket"],1)
        self.assertNotIn("private",str(result))
        self.assertEqual(self.tool("job",{"ticket":1})["structuredContent"]["version"],1)
        self.assertEqual(self.tool("forecast")["structuredContent"]["forecast_seconds"],15)
        self.assertIsNone(self.tool("estimate",{"profile":"test"})["structuredContent"]["seconds"])
        self.assertEqual(self.tool("history")["structuredContent"]["history"],[])
        for bad in [dict(machine="other"),dict(instance="other"),dict(argv=["evil"]),dict(interactive=True),
                    dict(owner="owner"),dict(priority=999),dict(key=""),dict(recipe=None)]:
            self.assertTrue(self.tool("submit",dict(spec,**bad))["isError"])
        self.assertTrue(self.tool("submit",dict(self.host,**request()),"owner")["isError"])
        self.assertTrue(self.tool("set_estimate", dict(self.host, ticket=1, revision=1, estimate_seconds=None))["isError"])
        self.assertTrue(self.tool("set_estimate",dict(self.host,ticket=1,revision=1,estimate_seconds=19))
                        ["structuredContent"]["estimate_seconds"]==19)
        self.tool("cancel",dict(self.host,ticket=1,revision=2))
        self.assertEqual(self.tool("history")["structuredContent"]["history"][0]["description"], spec["description"])
        self.assertEqual(len(self.tool("history",{"limit":1,"project_id":"local"})["structuredContent"]["history"]),1)
        self.assertFalse(self.tool("history",{"profile":"other"})["structuredContent"]["history"])

    def test_orchestrator_only_controls_and_strict_argument_validation(self):
        self.engine.mutate(actor(),"submit",request())
        self.assertFalse(self.tool("snapshot")["structuredContent"]["jobs"]["waiting"])
        state = self.tool("snapshot",who="orchestrator")["structuredContent"]
        self.assertEqual(len(state["jobs"]["waiting"]),1)
        args = dict(self.host,revision=1,mode="throughput",previous="priority")
        self.assertIn("error",self.send("tools/call",{"name":"queue_set_mode","arguments":args}))
        self.assertFalse(self.tool("set_mode",args,"orchestrator")["isError"])
        self.assertTrue(self.tool("set_mode",args,"orchestrator")["isError"])
        self.assertFalse(self.tool("events",{"after":0},"orchestrator")["isError"])
        self.assertTrue(self.tool("events",{"after":"x"},"orchestrator")["isError"])
        self.assertTrue(self.tool("job",{"ticket":True})["isError"])
        self.assertTrue(self.tool("job",{"id":2})["isError"])
        self.assertIn("error",self.send("tools/call",{"name":["not","text"]}))
        self.assertEqual(self.engine.store.settings()["mode"],"throughput")
        strict = dict(args, revision=2, previous="throughput", mode="strict")
        self.assertFalse(self.tool("set_mode", strict, "orchestrator")["isError"])
        self.assertEqual(self.engine.store.settings()["mode"], "strict")

    def test_review_answer_and_owner_view(self):
        args = dict(self.host,key="x",name="A round trip",recipe="test",estimate=15,priority=1,
                    description="Exercise the approval flow.",
                    review={"question":"Check this","impact":"Waiting"})
        self.assertFalse(self.tool("submit",args)["isError"])
        state = self.tool("snapshot",who="owner")["structuredContent"]
        self.assertEqual(len(state["reviews"]),1)
        action = dict(self.host,ticket=1,revision=1,question_revision=1)
        self.assertFalse(self.tool("answered",action)["isError"])
        self.assertTrue(self.tool("answered",action)["isError"])
