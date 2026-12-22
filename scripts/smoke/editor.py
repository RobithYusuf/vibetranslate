"""The Linux side of the smoke test: a GTK text editor that keeps a file equal to its text."""
import sys
import gi
gi.require_version("Gtk", "3.0")
from gi.repository import Gtk

path, text = sys.argv[1], sys.argv[2]
win = Gtk.Window(title="Smoke editor")
win.set_wmclass("smoke-editor", "Smoke-editor")
win.set_default_size(640, 260)
view = Gtk.TextView()
win.add(view)
buf = view.get_buffer()


def save(*_):
    with open(path, "w") as f:
        f.write(buf.get_text(buf.get_start_iter(), buf.get_end_iter(), True))


def left(*_):
    with open(path + ".blur", "a") as f:
        f.write("x")


buf.connect("changed", save)
buf.set_text(text)
win.connect("focus-out-event", left)
win.connect("destroy", Gtk.main_quit)
win.show_all()
win.move(60, 480)
view.grab_focus()
buf.select_range(buf.get_start_iter(), buf.get_end_iter())
Gtk.main()
