"""skim — videos in, notes out.

Usage:
  python skim.py                     # interactive walkthrough
  python skim.py "<yt link|file>"    # straight to it, defaults on
  python skim.py <src> --no-images --export html,obsidian
  python skim.py open [video-id]     # latest notes in the browser, with an ask box
  python skim.py share               # publish latest notes -> public URL
  python skim.py chat                # Q&A against the latest notes
  python skim.py index               # build/refresh search over every lecture
  python skim.py ask "<question>"    # cited answer from all lectures (no question = prompt loop)
  python skim.py ask "<q>" --sources # just show the matching moments, no LLM
"""
import argparse
import json
import os
import re
import sys
import threading

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
if BASE_DIR not in sys.path:
    sys.path.insert(0, BASE_DIR)

from src.datatransporter.youtudedata import AudioFromYT          # noqa: E402
from src.components.transcriber import transcribe                # noqa: E402
from src.components import notes_engine as ne                    # noqa: E402
from src.components import slide_extractor as se                 # noqa: E402
from src.export.html_renderer import render_html                  # noqa: E402
from src.export.obsidian_exporter import export_obsidian          # noqa: E402

DIM, RESET = "\033[2m", "\033[0m"
JOBS_DIR = os.path.join(BASE_DIR, "data", "jobs")

URL_RE = re.compile(r"(?:https?://|www\.)\S+", re.IGNORECASE)
_INVISIBLE = dict.fromkeys(map(ord, "\u200b\u200c\u200d\u2060\ufeff\r\t"))


def read_line(prompt):
    """input() that can't crash: EOF/Ctrl-C/read-errors -> None."""
    try:
        return input(prompt)
    except (EOFError, KeyboardInterrupt, OSError):
        print()
        return None


def restore_tty():
    """Self-heal a TTY left in raw mode by a crashed process — the
    literal '^M on Enter' bug. Harmless no-op when stdin isn't a tty."""
    try:
        if not sys.stdin.isatty() or os.name != "posix":
            return
        import termios
        attrs = termios.tcgetattr(sys.stdin)
        attrs[0] |= getattr(termios, "ICRNL", 0) | getattr(termios, "IXON", 0) \
            | getattr(termios, "BRKINT", 0)
        attrs[3] |= getattr(termios, "ICANON", 0) | getattr(termios, "ECHO", 0) \
            | getattr(termios, "ISIG", 0)
        termios.tcsetattr(sys.stdin, termios.TCSANOW, attrs)
    except Exception:
        pass


def clean_source(raw):
    """Survive messy pastes: quotes, tracking tails, invisible chars,
    wrapped link text like 'watch: https://... great video'."""
    if not raw:
        return ""
    s = raw.translate(_INVISIBLE).strip().strip("'\"")
    m = URL_RE.search(s)
    if m:
        return m.group(0).rstrip(".,;)]»”\"'")
    return s.strip()


# ------------------------------------------------------------------ ui

def blank():
    print()


def say(text="", dim=True):
    print(f"{DIM}{text}{RESET}" if dim else text)


def dot_spin(label, stop_event, state_getter=None):
    n = 0
    while not stop_event.is_set():
        n = (n + 1) % 4
        tail = ""
        if state_getter:
            tail = " " + state_getter()
        sys.stdout.write(f"\r  {label:<9}{DIM}{'.' * (2 + n)}{RESET}{tail:<22}")
        sys.stdout.flush()
        stop_event.wait(0.4)
    sys.stdout.write("\r\x1b[2K")
    sys.stdout.flush()


def with_spinner(label, fn):
    """Run fn() under a single spinning stage line; return its result."""
    evt = threading.Event()
    t = threading.Thread(target=dot_spin, args=(label, evt), daemon=True)
    t.start()
    try:
        return fn()
    finally:
        evt.set()
        t.join()


def stage(label, text=""):
    say(f"  {label:<9}{text}", dim=True)


# ------------------------------------------------------------------ stages

def is_url(source):
    return source.startswith(("http://", "https://", "www."))


def video_id(source):
    if is_url(source):
        tail = source
        if "v=" in source:
            tail = source.split("v=", 1)[1]
        elif "shorts/" in source:
            tail = source.split("shorts/", 1)[1]
        elif "youtu.be/" in source:
            tail = source.split("youtu.be/", 1)[1]
        else:
            tail = source.rstrip("/").split("/")[-1]
        return tail.split("&")[0].split("?")[0][:24] or "yt"
    return os.path.basename(source) or "file"


def fetch(source, need_audio=True, need_video=False, progress=None):
    """Parallel download of audio + video (the sequential-hours-old model)."""
    if not is_url(source):
        return source, (source if need_video else None)
    yt = AudioFromYT()
    results = {}

    def _a():
        try:
            results["audio"] = yt.audio(source, progress=progress,
                                        progress_tag="audio")
        except Exception as e:
            results["err"] = e

    def _v():
        if not need_video:
            return
        try:
            results["video"] = yt.video(source, progress=progress,
                                        progress_tag="video")
        except Exception as e:
            results["video_err"] = e        # video is optional: notes go on

    ta = threading.Thread(target=_a)
    tv = threading.Thread(target=_v)
    ta.start(); tv.start(); ta.join(); tv.join()
    if "err" in results:
        raise results["err"]
    return results["audio"], results.get("video")


def do_transcribe(audio, job_dir):
    out = transcribe(audio)
    os.replace(out["json"], os.path.join(job_dir, "transcript.json"))
    os.replace(out["txt"], os.path.join(job_dir, "transcript.txt"))
    return {"json": os.path.join(job_dir, "transcript.json"),
            "segments": out["segments"], "duration": out["duration"]}


def do_slides(video, job_dir):
    return stage_slides(video, job_dir)


def stage_slides(video, job_dir):
    se.extract_slides(video, out_dir=os.path.join(job_dir, "slides"))
    return os.path.join(job_dir, "slides", "slides.json")


def do_notes(transcript_json, slides_json, job_dir):
    res = ne.run(transcript_json, slides_json,
                 out_dir=os.path.join(job_dir, "notes"))
    return res["notes"], res["path"]


def do_export(notes, formats, job_dir, video_url=None):
    paths = {}
    formats = set(formats)
    if "pdf" in formats:
        # pdf renders from the html; keep it even if html wasn't requested
        formats.add("html")
    if "html" in formats:
        paths["html"] = render_html(notes, out_dir=os.path.join(job_dir, "html"),
                                    video_url=video_url)
    if "pdf" in formats:
        from src.export.pdf_exporter import export_pdf
        paths["pdf"] = export_pdf(paths["html"],
                                  os.path.join(job_dir, "notes.pdf"))
    if "obsidian" in formats:
        paths["obsidian"] = export_obsidian(notes)
    if "notion" in formats:
        from src.export.notion_exporter import export_notion
        paths["notion"] = export_notion(notes, notion=None,
                                        image_dir_base=job_dir)
    return paths


def video_url_of(source):
    return source if is_url(source) else None


# ------------------------------------------------------------------ pipeline

def run_worker(label, fn):
    """Run fn in a thread with spinner; propagate exceptions via result."""
    out = {}

    def run():
        try:
            out["r"] = fn()
        except Exception as e:  # surface at join point
            out["exc"] = e
    return threading.Thread(target=run, daemon=True), out


def run_job(source, images=True, formats=("html",), out_dir=None):
    job_dir = out_dir or os.path.join(JOBS_DIR, video_id(source))
    os.makedirs(job_dir, exist_ok=True)
    transcript_json = os.path.join(job_dir, "transcript.json")
    slides_json = os.path.join(job_dir, "slides", "slides.json")
    notes_path = os.path.join(job_dir, "notes", "notes.json")

    have_transcript = os.path.exists(transcript_json)
    have_slides = os.path.exists(slides_json)
    have_notes = os.path.exists(notes_path)
    need_video = images and not have_slides

    blank(); say(video_id(source)); blank()

    audio = video = None
    if need_video or not have_transcript:
        state = {}

        def on_progress(tag, text):
            state[tag] = text

        def _check():  # live display: "audio 34/56MB · video 102MB"
            bits = [f"{k} {state[k]}" for k in sorted(state)]
            return " · ".join(bits)

        evt = threading.Event()
        spinner = threading.Thread(target=dot_spin, args=("fetch", evt, _check),
                                   daemon=True)
        spinner.start()
        try:
            audio, video = fetch(source, need_audio=not have_transcript,
                                 need_video=need_video, progress=on_progress)
        finally:
            evt.set()
            spinner.join(timeout=1)

    # transcription (threaded + spinner), parallel with slide extraction
    t_thread = t_out = evt = spinner = None
    if not have_transcript:
        t_thread, t_out = run_worker(
            "listen", lambda: do_transcribe(audio, job_dir))
        t_thread.start()
        evt = threading.Event()
        spinner = threading.Thread(target=dot_spin, args=("listen", evt),
                                   daemon=True)
        spinner.start()
    else:
        stage("listen", "cached")

    s_thread = s_out = s_evt = None
    if need_video and video:
        s_thread, s_out = run_worker(
            "see", lambda: do_slides(video, job_dir))
        s_thread.start()
        s_evt = threading.Event()
        s_spin = threading.Thread(target=dot_spin, args=("see", s_evt),
                                  daemon=True)
        s_spin.start()

    # join transcription while its spinner runs
    if t_thread:
        t_thread.join()
        evt.set()
        spinner.join(timeout=1)
        if "exc" in t_out:
            raise t_out["exc"]
        t_res = t_out["r"]
        stage("listen", f"{t_res['segments']} lines · {t_res['duration'] / 60:.0f} min")
        t_json = t_res["json"]
    else:
        t_json = transcript_json

    if s_thread:
        s_thread.join()
        s_evt.set()
        if "exc" in s_out:
            stage("see", "skipped")           # notes go on without diagrams
        else:
            n_slides = len(json.load(open(s_out["r"], encoding="utf-8")))
            stage("see", f"{n_slides} diagrams")

    if have_notes:
        notes = json.load(open(notes_path, encoding="utf-8"))
        stage("notes", "cached")
    else:
        notes, _ = with_spinner("notes", lambda: do_notes(
            t_json, s_out["r"] if s_out and "r" in s_out and os.path.exists(
                s_out["r"]) else (slides_json if have_slides else None),
            job_dir))
        stage("notes", f"{len(notes.get('sections', []))} sections")

    blank()
    paths = with_spinner("export", lambda: do_export(
        notes, formats, job_dir, video_url=source if is_url(source) else None))
    for k in sorted(paths):
        v = paths[k]
        if k == "notion":
            stage(k, ("sent · " + str(v.get("url", ""))[:60])
                  if v.get("ok") else "not configured (.env)")
        elif k == "html":
            if "html" in formats:  # only surface html when it was requested
                stage(k, v.replace(BASE_DIR + os.sep, ""))
        else:
            display = v["hub"] if isinstance(v, dict) else v
            stage(k, display.replace(BASE_DIR + os.sep, ""))

    requested = [k for k in ("obsidian", "notion") if k in formats]
    handoff(paths, pre_chosen=requested or None,
            ensure=lambda kind: do_export(notes, [kind], job_dir,
                                          video_url=video_url_of(source)).get(kind))
    blank()
    stage("done")
    blank()
    preferred = paths.get("pdf") or paths.get("html")
    if preferred:
        say(f"  view: {preferred}")
    if paths.get("html"):
        say(f"  ask questions in the notes: python skim.py open "
            f"{os.path.basename(os.path.normpath(job_dir))}")
    return paths


# ------------------------------------------------------------------ handoff

import webbrowser as _wb


def _stdin_tty():
    return sys.stdin.isatty()


def ask_import(pre_chosen=None):
    """Interactive hand-off question after the HTML exists.
    pre_chosen: formats already requested via --export (those auto-open)."""
    if pre_chosen:
        return list(pre_chosen)
    if not _stdin_tty():
        return []
    blank()
    say("import into an app?  o) obsidian  n) notion  enter) none")
    answer = input("  > ").strip().lower()
    chosen = []
    if "o" in answer:
        chosen.append("obsidian")
    if "n" in answer:
        chosen.append("notion")
    return chosen


def open_in_app(kind, result):
    """Open the created note directly in the target app, editable."""
    if kind == "obsidian":
        if not isinstance(result, dict) or not result.get("hub"):
            return
        vault = result.get("vault_root") or \
            os.path.dirname(os.path.dirname(result["hub"]))
        rel = result.get("rel_path") or os.path.basename(result["hub"])
        params = urlencode({
            "vault": os.path.basename(os.path.normpath(vault)),
            "file": rel.replace(os.sep, "/"),
        })
        _wb.open(f"obsidian://open?{params}")
    elif kind == "notion":
        if isinstance(result, dict) and result.get("ok"):
            _wb.open(result.get("url", ""))
        else:
            stage("notion", "needs NOTION_TOKEN + NOTION_PARENT_ID in .env")


def handoff(export_paths, pre_chosen=None, ensure=None):
    """Ask (or honor --export flags) -> open chosen notes in their apps.
    ensure(kind) lazily produces a missing export instead of dead-ending."""
    chosen = ask_import(pre_chosen)
    for kind in chosen:
        result = export_paths.get(kind)
        if result is None and ensure:
            try:
                result = ensure(kind)
                export_paths[kind] = result
            except Exception as e:
                stage(kind, f"import failed: {e}")
                continue
        open_in_app(kind, result)
        stage(kind, f"opened in {kind}")


from urllib.parse import urlencode  # noqa: E402  (top-mounted for hashing minimalism)

def chat():
    from src.chabot.chatbot import ChatBot
    from src.components.transcriber import TRANSCRIPT_DIR
    import glob as g
    dirs = sorted(g.glob(os.path.join(TRANSCRIPT_DIR, "*", "transcript.txt")))
    if not dirs:
        say("  no transcript yet — generate notes first")
        return
    say(f"  chat on: {os.path.basename(os.path.dirname(dirs[-1]))}")
    say("  ask away — empty line exits")
    blank()
    bot = ChatBot(txt_path=dirs[-1])
    while True:
        try:
            q = input("  > ").strip()
        except (EOFError, KeyboardInterrupt):
            blank(); break
        if not q:
            blank(); break
        blank()
        say(f"  {bot.ask(q)}")
        blank()


def ask(argv=None):
    """Search across every indexed lecture; answers cite lecture @ timestamp."""
    from src.rag import cli as rag
    from src.rag.answer import format_timestamp
    argv = list(argv or [])
    sources_only = "--sources" in argv
    argv = [a for a in argv if a != "--sources"]

    def one(q):
        blank()
        result = with_spinner("search", lambda: rag.run_ask(BASE_DIR, q, say, sources_only))
        if sources_only:
            for h in result:
                c = h.chunk
                say(f"  {h.score:6.2f}  {c.video_title} @ {format_timestamp(c.start_sec)}", dim=False)
                say(f"          {c.text[:160]}…")
        else:
            for line in rag.format_answer(result).splitlines():
                print(f"  {line}")
        blank()

    if argv:
        one(" ".join(argv)); return
    say("  ask across all your lectures — empty line exits")
    while True:
        q = read_line("  > ")
        if not q or not q.strip():
            blank(); return
        one(q.strip())


# ------------------------------------------------------------------ cli

def parse_args(argv):
    p = argparse.ArgumentParser(prog="skim", add_help=False,
                                description="video → notes")
    p.add_argument("source", nargs="?", default=None)
    p.add_argument("--images", dest="images", action="store_true")
    p.add_argument("--no-images", dest="images", action="store_false")
    p.add_argument("--export", default="html")
    p.add_argument("--out", default=None)
    p.set_defaults(images=None)
    if not argv:
        return p.parse_args([]), p
    if argv[0] in ("-h", "--help", "help"):
        argv = ["--help"]
    try:
        return p.parse_args(argv), p
    except SystemExit:
        raise


def interactive(args):
    """Walk the user through; survive EOF, messy pastes, empty inputs."""
    if args.source:
        args.source = clean_source(args.source)
        return args
    blank(); say("paste a youtube link or a local video path")
    blank()
    for _ in range(3):
        raw = read_line("  > ")
        if raw is None:
            say("nothing given — bye")
            sys.exit(0)
        args.source = clean_source(raw)
        if args.source:
            break
        blank(); say("that was empty — paste the link again", dim=True)
        blank()
    if not args.source:
        say("still empty — bye")
        sys.exit(0)
    if args.images is None:
        blank(); say("extract diagrams from the video? [Y/n]")
        answer = read_line("  > ")
        args.images = True if not answer else \
            answer.strip().lower() not in ("n", "no")
    return args


def share(argv=None):
    argv = argv or []
    from src.export import share as sh
    blank(); say("share")
    src = argv[0] if argv else None
    try:
        html = sh.find_latest_html(job_id=src)
    except FileNotFoundError as e:
        say(str(e)); blank(); return
    vid = os.path.basename(os.path.dirname(os.path.dirname(html)))
    say(vid, dim=True)
    with_spinner("publish", lambda: sh.publish(html, vid))
    url = sh.pages_base_from_remote(sh.get_origin_url()) + f"/{vid}.html"
    if sh.is_live(url):
        stage("live", url)
        _wb.open(url)
    else:
        stage("url", url)
        say("if it 404s: enable Pages once — repo Settings → Pages → "
            "Source: gh-pages", dim=True)
    blank()


def open_notes(argv=None):
    """Serve a lecture's notes on localhost with an "ask the lecture" box."""
    argv = list(argv or [])
    from src.export import notes_server as srv
    from src.export.share import find_latest_html
    no_browser = "--no-browser" in argv
    argv = [a for a in argv if a != "--no-browser"]
    blank()
    try:
        html = find_latest_html(job_id=argv[0] if argv else None)
    except FileNotFoundError as e:
        say(f"  {e}"); blank(); return
    vid = os.path.basename(os.path.dirname(os.path.dirname(html)))
    say(vid, dim=True)
    try:
        asker, store = with_spinner("load", lambda: srv.lecture_asker(BASE_DIR, vid))
    except Exception as e:
        say(f"  can't answer questions: {e}", dim=True); blank(); return
    try:
        server = srv.bind(handler=srv.make_handler(html, asker))
    except OSError as e:
        store.close(); say(f"  {e}", dim=True); blank(); return
    url = f"http://127.0.0.1:{server.server_address[1]}/"
    stage("open", url)
    say("  ask from the button at the bottom-left · ctrl-c to stop", dim=True)
    blank()
    if not no_browser:
        _wb.open(url)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        blank()
    finally:
        server.server_close()
        store.close()


def main(argv=None):
    argv = list(sys.argv[1:] if argv is None else argv)
    if argv and argv[0] == "open":
        restore_tty(); open_notes(argv[1:]); return
    if argv and argv[0] == "chat":
        restore_tty(); chat(); return
    if argv and argv[0] == "share":
        restore_tty(); share(argv[1:]); return
    if argv and argv[0] == "index":
        from src.rag.cli import run_index
        blank(); run_index(BASE_DIR, say); blank(); return
    if argv and argv[0] == "ask":
        restore_tty(); ask(argv[1:]); return
    restore_tty()
    args, _ = parse_args(argv)
    args = interactive(args)
    images = True if args.images is None else bool(args.images)
    formats = [f.strip() for f in (args.export or "html").split(",") if f.strip()]
    blank()
    try:
        run_job(args.source, images=images, formats=formats, out_dir=args.out)
    except KeyboardInterrupt:
        blank(); say("cancelled"); blank()
    except Exception as e:
        blank(); say(f"error: {e}", dim=True); blank()
        raise


if __name__ == "__main__":
    main()
