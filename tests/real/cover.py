"""Stands for the user's own program: covers the target, has the keyboard, and writes down what arrives or changes."""
import json
import sys
import time
import tkinter

root = tkinter.Tk()
root.title("The user's program")
root.geometry("900x800+80+80")
text = tkinter.Text(root)
text.pack(fill="both", expand=True)


def say(what):
    print(json.dumps({"t": time.time(), "what": what}), flush=True)


for name in ("Key", "Button", "FocusIn", "FocusOut"):
    text.bind(f"<{name}>", lambda event, name=name: say(name))
root.lift()
root.attributes("-topmost", True)
root.after(300, lambda: (root.attributes("-topmost", False), root.focus_force(), text.focus_set()))
root.after(int(float(sys.argv[1]) * 1000), root.destroy)
root.mainloop()
