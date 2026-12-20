from unittest import TestCase
from unittest.mock import patch, Mock
from io import BytesIO, StringIO
from types import SimpleNamespace
import contextlib

from omq import CONFLICT, Fault
from omq.attach import (attach, session, frame, keyboard, next_bytes, start_reader, shape, DETACH, INPUT_END)


class Attach(TestCase):
    def setUp(self):
        self.out = BytesIO()
        self.err = StringIO()
        self.keys = contextlib.nullcontext(lambda: DETACH)
        self.running = dict(state="running", attempt=1, interactive=True)
        self.terminal = dict(outcome="succeeded", state="succeeded", exit_code=0)

    def test_detach_then_replay_output_and_follow(self):
        page = dict(data="YQ==",offset=1,finished=False)
        last = dict(data="",offset=1,finished=True)
        send = Mock(side_effect=[dict(state="waiting"),self.running,dict(key="s"),page,{}])
        with patch("omq.attach.keyboard",return_value=self.keys),patch("omq.attach.shape",return_value={}):
            self.assertEqual(attach(send,3,self.out,self.err,Mock()),0)
        self.assertEqual(send.call_args.args[0],"/v1/jobs/3/detach")
        self.assertEqual(self.out.getvalue(),b"a")
        another = Mock(side_effect=[self.terminal,dict(page,finished=True),last,self.terminal])
        self.assertEqual(attach(another,3,self.out,self.err,Mock()),0)
        self.assertEqual(self.out.getvalue(),b"aa")
        with self.assertRaises(Fault):
            attach(Mock(return_value=dict(self.running, interactive=False)),1,self.out,self.err,Mock())

    def test_frames_final_input_and_half_closed_client(self):
        send = Mock(side_effect=[dict(data="",offset=0,finished=False),{},dict(data="",offset=0,finished=True)])
        with patch("omq.attach.shape",return_value={"cols":80,"rows":24}):
            self.assertTrue(session(send,"/path",self.out,dict(key="s",generation=1),lambda:b"yes"))
        self.assertEqual(send.call_args_list[1].args[1]["data"],"eWVz")
        empty = Mock(return_value=dict(data="",offset=0,finished=True))
        self.assertTrue(session(empty,"/path",self.out,None,Mock()))
        self.assertEqual(frame(INPUT_END,{},1)["data"],"BA==")
        self.assertEqual(frame(None,{},2)["data"],"")
        self.assertIn("rows",shape())
        for finished in (False,True):
            source = Mock(side_effect=[dict(data="",offset=0,finished=False),
                                      Fault("expired",CONFLICT), dict(data="",offset=0,finished=finished)])
            if finished:
                self.assertTrue(session(source,"/path",self.out,dict(key="s"),lambda:b"x"))
            else:
                with self.assertRaises(Fault):
                    session(source,"/path",self.out,dict(key="s"),lambda:b"x")

    def test_local_driver_injected_input(self):
        stream = Mock()
        stream.fileno.return_value = 10
        with patch("omq.attach.os.read",return_value=b"x"),patch("omq.attach.select.select",return_value=([10],[],[])):
            self.assertEqual(next_bytes(10),b"x")
        with patch("omq.attach.select.select",return_value=([],[],[])):
            self.assertIsNone(next_bytes(10))
        stream.isatty.return_value = True
        terminal = Mock()
        tty = Mock()
        with patch.dict("sys.modules",termios=terminal,tty=tty),patch("omq.attach.next_bytes",return_value=b"a"):
            with keyboard(stream, False) as keys:
                self.assertEqual(keys(),b"a")
            tty.setraw.assert_called_once()
            terminal.tcsetattr.assert_called_once()
        stream.isatty.return_value = False
        with patch("omq.attach.next_bytes",side_effect=[b"",None]):
            with keyboard(stream, False, Mock()) as keys:
                self.assertEqual(keys(),INPUT_END)
                self.assertIsNone(keys())
        with patch("omq.attach.start_reader",return_value=lambda:b"x"):
            with keyboard(stream, True) as keys:
                self.assertEqual(keys(),b"x")
        with patch("omq.attach.os.read",side_effect=[b"z",b""]):
            with patch("omq.attach.threading.Thread",side_effect=lambda target,daemon:SimpleNamespace(start=target)):
                reader = start_reader(10)
                self.assertEqual(reader(),b"z")
                self.assertEqual(reader(),b"")

    def test_complete_live_session_before_client_closes(self):
        first = dict(data="",offset=0,finished=False)
        last = dict(data="",offset=1,finished=True)
        chunk = dict(last,data="YQ==")
        send = Mock(side_effect=[self.running,dict(key="s"),first,Fault("lost"),chunk,last,{},self.terminal])
        with patch("omq.attach.keyboard",return_value=contextlib.nullcontext(lambda:b"x")):
            self.assertEqual(attach(send,3,self.out,self.err,Mock()),0)
        self.assertEqual(self.out.getvalue(),b"a")
