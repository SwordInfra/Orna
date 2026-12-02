#!/usr/bin/python3
"""Isolated test-only portal; select only the disposable fixture directory."""
import sys
from pathlib import Path
import dbus
import dbus.service
from dbus.mainloop.glib import DBusGMainLoop
from gi.repository import GLib
SERVICE = "org.freedesktop.portal.Desktop"
DESKTOP = "/org/freedesktop/portal/desktop"
CHOOSER = "org.freedesktop.portal.FileChooser"
REQUEST = "org.freedesktop.portal.Request"
PROPERTIES = "org.freedesktop.DBus.Properties"
payload = Path(sys.argv[1]).resolve(strict=True)
ready, receipt = map(Path, sys.argv[2:4])
assert payload.is_dir() and not any(payload.iterdir())
DBusGMainLoop(set_as_default=True)
bus = dbus.SessionBus()
name = dbus.service.BusName(SERVICE, bus=bus, do_not_queue=True)
class Request(dbus.service.Object):
    @dbus.service.signal(REQUEST, signature="ua{sv}")
    def Response(self, response, results):
        pass
    @dbus.service.method(REQUEST, in_signature="", out_signature="")
    def Close(self):
        self.remove_from_connection()
class Portal(dbus.service.Object):
    @dbus.service.method(PROPERTIES, in_signature="ss", out_signature="v")
    def Get(self, interface, prop):
        if interface == CHOOSER and prop == "version":
            return dbus.UInt32(4, variant_level=1)
        raise dbus.exceptions.DBusException("unknown property")
    @dbus.service.method(PROPERTIES, in_signature="s", out_signature="a{sv}")
    def GetAll(self, interface):
        return {"version": dbus.UInt32(4)} if interface == CHOOSER else {}
    @dbus.service.method(CHOOSER, in_signature="ssa{sv}", out_signature="o", sender_keyword="sender")
    def OpenFile(self, parent, title, options, sender=None):
        if not options.get("directory") or options.get("multiple"):
            raise dbus.exceptions.DBusException("unexpected chooser request")
        token = str(options["handle_token"])
        component = sender.lstrip(":").replace(".", "_")
        path = f"{DESKTOP}/request/{component}/{token}"
        request = Request(name, path)
        def respond():
            with receipt.open("a", encoding="utf-8") as f:
                f.write(str(title) + "\n")
            request.Response(dbus.UInt32(0), {"uris": dbus.Array([payload.as_uri()], signature="s")})
            return False
        GLib.timeout_add(200, respond)
        return dbus.ObjectPath(path)
portal = Portal(name, DESKTOP)
ready.write_text("ready")
GLib.MainLoop().run()
