"""Receive a real GTK drop on an isolated X display."""
import json
from pathlib import Path
from urllib.parse import unquote, urlparse

import gi

gi.require_version("Gtk", "3.0")
gi.require_version("Gdk", "3.0")
from gi.repository import Gdk, Gtk


def receive(widget, context, x, y, data, info, timestamp):
    paths = [Path(unquote(urlparse(uri).path)) for uri in data.get_uris()]
    print(json.dumps([[f.name, *f.read_bytes()] for f in paths]), flush=True)
    Gtk.main_quit()


window = Gtk.Window(title="Attachment drop target")
window.set_default_size(260, 800)
window.move(1000, 0)
window.drag_dest_set(Gtk.DestDefaults.ALL, [Gtk.TargetEntry.new("text/uri-list", 0, 1)], Gdk.DragAction.COPY)
window.connect("drag-data-received", receive)
window.show_all()
Gtk.main()
