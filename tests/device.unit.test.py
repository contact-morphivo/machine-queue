from io import BytesIO
from types import SimpleNamespace
import subprocess
from unittest import TestCase
from unittest.mock import Mock, patch
from omq.device import (Device, activate, redirect, capture, pump, transmit, run_windows,
                        INPUT_END, TRUNCATED, terminal_inheritance, terminal_pair)
from omq import Fault


class Devices(TestCase):
    def test_terminal_pair_lifetime_and_bounded_log(self):
        with patch("omq.device.os.close") as close, patch("omq.device.terminal_pair", return_value=(99,100)), \
             patch("omq.device.terminal_inheritance",return_value=(100,{})):
            with Device(True) as io:
                self.assertEqual(io.receiver,100)
                self.assertEqual(io.descriptor,100)
                self.assertEqual(io.publisher,99)
                io.transferred()
                self.assertIsNone(io.receiver)
            self.assertEqual([x.args[0] for x in close.call_args_list],[100,99])
        with Device(False) as io:
            io.transferred()
            self.assertIsNone(io.descriptor)
            self.assertEqual(io.options,{})
        with patch("omq.device.os.openpty",return_value=(10,11),create=True):
            self.assertEqual(terminal_pair(False),(10,11))
        with patch("omq.device.os.pipe",return_value=(88,99)):
            self.assertEqual(terminal_pair(True),(99,88))
        self.assertEqual(terminal_inheritance(12, False), (12, {"pass_fds":(12,)}))
        output = BytesIO()
        source = Mock(side_effect=[b"abc",b"de",b"fg",b""])
        capture(8,output,4,source)
        self.assertEqual(output.getvalue(), b"abcd"+TRUNCATED)
        capture(8,output,4,Mock(side_effect=OSError()))
        self.assertEqual(output.getvalue(), b"abcd"+TRUNCATED)

    def test_windows_uses_explicit_handle_and_preserves_real_exit_code(self):
        crt = Mock()
        crt.get_osfhandle.return_value = 22
        crt.open_osfhandle.return_value = 11
        with patch.dict("sys.modules",msvcrt=crt), patch("omq.device.os.set_inheritable") as enable, \
                patch("omq.device.subprocess.STARTUPINFO", create=True) as info, patch("omq.device.os.close") as close, \
                patch("omq.device.subprocess.call",return_value=13) as call:
            descriptor, options = terminal_inheritance(11, True)
            self.assertEqual(descriptor,22)
            enable.assert_called_once_with(11,True)
            self.assertEqual(options["startupinfo"].lpAttributeList, {"handle_list":[22]})
            self.assertIs(options["startupinfo"],info.return_value)
            self.assertEqual(run_windows(["cmd"],{},None),13)
            self.assertEqual(call.call_args.kwargs["stdin"],subprocess.DEVNULL)
            self.assertEqual(run_windows(["cmd"],{},22),13)
            self.assertEqual(call.call_args.kwargs["stdin"],11)
            close.assert_called_once_with(11)

    def test_terminal_control_and_driver(self):
        fcntl = Mock()
        tty = SimpleNamespace(TIOCSCTTY=1,TIOCSWINSZ=2)
        with patch.dict("sys.modules",fcntl=fcntl,termios=tty), patch("omq.device.os.dup2") as dup, \
                patch("omq.device.os.close"), patch("omq.device.os.write",return_value=1) as write:
            activate(19)
            self.assertEqual(dup.call_count,3)
            redirect(19,dict(data="QUI=",rows=12,cols=44),False)
            self.assertEqual(write.call_count,2)
            self.assertEqual(fcntl.ioctl.call_count,2)
            redirect(19,dict(rows=2,cols=8),True)
            redirect(19,{},False)
            self.assertEqual(fcntl.ioctl.call_count,2)
        response = Mock(side_effect=[Fault("retry"),{"data":"YQ=="}, OSError()])
        stop = Mock(wait=Mock(side_effect=[False,False,False,True]))
        with patch("omq.device.redirect") as send:
            transmit(None,{},17,stop,response)
            send.assert_called_once_with(17,{"data":"YQ=="})
        self.assertEqual(INPUT_END,b"\x04")

    def test_pumps_close_in_both_modes(self):
        child = Mock()
        child.stdout.fileno.return_value=17
        with patch("omq.device.threading.Thread") as thread:
            with pump(None,{},None,child,Mock()):
                self.assertEqual(thread.call_count,1)
            child.stdout.close.assert_called_once()
            thread.reset_mock()
            child.stdout=None
            with pump(None,{},18,child,Mock()):
                self.assertEqual(thread.call_count,2)
            self.assertEqual(thread.return_value.join.call_count,2)
