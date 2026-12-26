#!/usr/bin/env python3
"""Quits the installed Full Circle over and over and checks that nothing is left behind.

  native/macos/quit-check.py <how> [rounds] [--sync] [--burst] [--wait SECONDS]

how:     quit (what the Dock sends), cmdq, menu, term, kill9, or all
--dialog leave the first-time "Quit Full Circle?" dialog open first (quit, term and kill9 only)
--sync   start a full sync just before quitting
--burst  flood the window with source updates first (this used to deadlock the app)

A round passes when the app, its daemon and all three ports are gone within 2 seconds.
cmdq and menu need Accessibility for whatever runs this script. Leaves the app running.
"""
import json, os, signal, subprocess, sys, time, urllib.request
from concurrent.futures import ThreadPoolExecutor

APP = os.path.expanduser("~/Applications/Full Circle.app")
DATA = os.path.expanduser("~/Library/Application Support/One Context")
PORTS = (47615, 47616, 47617)
LIMIT = 2.0


def run(*a):
    return subprocess.run(a, capture_output=True, text=True).stdout


def pids(name):
    return [int(x) for x in run("pgrep", "-f", rf"(Full Circle|One Context)\.app/Contents/MacOS/{name}").split()]


def bound():
    return [p for p in PORTS if run("/usr/sbin/lsof", "-tnP", f"-iTCP:{p}", "-sTCP:LISTEN")]


def api(path, body=None, timeout=5):
    token = open(f"{DATA}/ui.token").read().strip()
    req = urllib.request.Request(f"http://127.0.0.1:47615/api/{path}", json.dumps(body).encode() if body is not None else None,
                                 {"authorization": f"Bearer {token}", "content-type": "application/json"})
    return json.load(urllib.request.urlopen(req, timeout=timeout))


def healthy():
    try:
        return api("health", timeout=1).get("ok") is True
    except Exception:
        return False


def until(f, secs):
    start = time.time()
    while time.time() - start < secs:
        if f():
            return time.time() - start
        time.sleep(0.03)
    return None


def osa(*lines):
    subprocess.Popen(["osascript", *[x for l in lines for x in ("-e", l)]], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def send(how):
    front = f'tell application "{APP}" to activate'
    if how == "quit":
        # NSRunningApplication sends the Dock's quit event and needs no Automation consent.
        subprocess.Popen(["osascript", "-l", "JavaScript", "-e", 'ObjC.import("AppKit"); $.NSRunningApplication.runningApplicationsWithBundleIdentifier("com.onecontext.app").js.forEach((a) => a.terminate)'],
                         stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        return 0
    if how in ("cmdq", "menu"):
        subprocess.run(["osascript", "-e", front, "-e", "delay 0.4"])
        osa('tell application "System Events" to ' + ('keystroke "q" using command down' if how == "cmdq" else
            'tell process "OneContext" to click menu item "Quit Full Circle" of menu 1 of menu bar item 2 of menu bar 1'))
        return 0
    for p in pids("OneContext$"):
        os.kill(p, {"term": signal.SIGTERM, "kill9": signal.SIGKILL}[how])


def round_(how, i, opts):
    subprocess.run(["open", APP])
    up = until(lambda: pids("OneContext$") and healthy(), 20)
    time.sleep(opts["wait"])
    app = pids("OneContext$")
    # One daemon, started by this app. Its own helpers (octool and source CLIs) may be running under it.
    daemon = pids(r"node .*/server/src/main\.mjs")
    owned = len(daemon) == 1 and run("ps", "-o", "ppid=", "-p", str(daemon[0])).split() == [str(p) for p in app]
    if opts["burst"]:
        run("osascript", "-e", f'tell application "{APP}" to activate')
        src = api("state")["sources"][0]["id"]
        with ThreadPoolExecutor(32) as ex:  # an empty config changes nothing but announces "sources"
            list(ex.map(lambda _: api(f"sources/{src}", {"config": {}}), range(600)))
        time.sleep(1)
    if opts["sync"]:
        api("sync", {})
        time.sleep(0.7)
    if opts["dialog"]:
        run("defaults", "delete", "com.onecontext.app", "quitExplained")
        run("osascript", "-e", f'tell application "{APP}" to activate', "-e", "delay 0.4", "-e", 'tell application "System Events" to keystroke "q" using command down', "-e", "delay 0.8")
        if not pids("OneContext$"):
            print("the dialog didn't open")
    threads = len(run("ps", "-M", str(app[0])).splitlines()) - 1 if app else 0
    start = time.time()
    send(how)
    until(lambda: not pids("OneContext$"), 15)
    gone = time.time() - start
    until(lambda: not pids(""), 5) and until(lambda: not bound(), 5)
    left, ports, total = pids(""), bound(), time.time() - start
    ok = bool(up) and owned and not left and not ports and total < LIMIT
    print(f"{how:5} {i:2}  up {up or 0:.1f}s  threads {threads:3}  app gone {gone:.2f}s  all gone {total:.2f}s  "
          + ("ok" if ok else f"FAIL started={bool(up)} owned={owned} left={left} ports={ports}"), flush=True)
    return ok


args = sys.argv[1:]
opts = {"sync": "--sync" in args, "burst": "--burst" in args, "dialog": "--dialog" in args, "wait": float(args[args.index("--wait") + 1]) if "--wait" in args else 1.0}
how = args[0] if args else "all"
rounds = int(args[1]) if len(args) > 1 and args[1].isdigit() else 5
bad = 0
for h in ["quit", "cmdq", "menu", "term", "kill9"] if how == "all" else [how]:
    good = sum(round_(h, i + 1, opts) for i in range(rounds))
    bad += rounds - good
    print(f"{h}: {good}/{rounds}", flush=True)
subprocess.run(["open", APP])
sys.exit(1 if bad else 0)
