#!/usr/bin/env python3
import argparse
import json
import os
import sqlite3
import subprocess
import sys
import time
import webbrowser
from contextlib import nullcontext
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import parse_qs, urlsplit
from urllib.request import ProxyHandler, build_opener

from workbench_assistant import assistant_turn
from workbench_flow import Flow
from workbench_planning import canvas_snapshot, generate_report, initialize_planning, read_report, today, update_canvas
from workbench_ideas import preview_ideas
from workbench_model import ModelConfig, ModelError
from workbench_store import (IDEA_COLUMNS, MATERIAL_STATES, MAX_MARKDOWN, MAX_REQUEST, PROJECT_DIR, STATES,
                             TASK_QUADRANTS, Store, WorkbenchError)


APP_NAME = "personal-workbench"
APP_VERSION = 9
HOST = "127.0.0.1"
STATIC_DIR = PROJECT_DIR / "web"
STATIC = {
    "/": (STATIC_DIR / "index.html", "text/html; charset=utf-8"),
    "/app.css": (STATIC_DIR / "app.css", "text/css; charset=utf-8"),
    "/app.js": (STATIC_DIR / "app.js", "text/javascript; charset=utf-8"),
    "/work.js": (STATIC_DIR / "work.js", "text/javascript; charset=utf-8"),
    "/assistant.js": (STATIC_DIR / "assistant.js", "text/javascript; charset=utf-8"),
    "/planning.js": (STATIC_DIR / "planning.js", "text/javascript; charset=utf-8"),
    "/flow.js": (STATIC_DIR / "flow.js", "text/javascript; charset=utf-8"),
    "/ideas.js": (STATIC_DIR / "ideas.js", "text/javascript; charset=utf-8"),
    "/board.js": (STATIC_DIR / "board.js", "text/javascript; charset=utf-8"),
    "/work.css": (STATIC_DIR / "work.css", "text/css; charset=utf-8"),
    "/ideas.css": (STATIC_DIR / "ideas.css", "text/css; charset=utf-8"),
    "/board.css": (STATIC_DIR / "board.css", "text/css; charset=utf-8"),
    "/markdown-it.min.js": (STATIC_DIR / "vendor" / "markdown-it.min.js", "text/javascript; charset=utf-8"),
    "/icons.png": (STATIC_DIR / "icons.png", "image/png"),
    "/favicon.png": (STATIC_DIR / "favicon.png", "image/png"),
    "/personal-workbench.zip": (PROJECT_DIR / "skills" / "personal-workbench.zip", "application/zip"),
}
CSP = ("default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; "
       "connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'")


def app_url(port):
    return f"http://{HOST}:{port}/"


def item_url(port, item):
    return f"{app_url(port)}#{item['kind']}/{item['id']}"


def article_in_editor(path):
    command = ["open" if sys.platform == "darwin" else "xdg-open", path]
    process = subprocess.run(command, capture_output=True, timeout=8)
    if process.returncode:
        raise WorkbenchError("系统未能打开文章，请复制路径后用本机编辑器打开。", 503)


def open_material(item, index):
    materials = item.get("materials", [])
    if item["kind"] != "idea" or index < 0 or index >= len(materials):
        raise WorkbenchError("找不到这项素材。", 404)
    reference = materials[index]["reference"]
    if urlsplit(reference).scheme:
        raise WorkbenchError("请直接点击网页素材的链接。")
    path = (PROJECT_DIR.parents[1] / Path(reference).expanduser()).resolve()
    if not path.exists():
        raise WorkbenchError("找不到这个本机路径，请检查素材是否已移动。", 404)
    readable = {".md", ".txt", ".pdf", ".png", ".jpg", ".jpeg", ".webp", ".mp3", ".wav", ".mp4", ".mov", ".webm"}
    if sys.platform == "darwin":
        if path.is_file() and path.suffix.casefold() in readable:
            command = ["open", str(path)]
        else:
            command = ["open", "-R", str(path)]
    else:
        command = ["xdg-open", str(path if path.is_file() and path.suffix.casefold() in readable else path.parent)]
    process = subprocess.run(command, capture_output=True, timeout=8)
    if process.returncode:
        raise WorkbenchError("系统暂时无法打开这项素材。", 503)


class WorkbenchServer(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, port, store):
        super().__init__((HOST, port), Handler)
        self.store = store
        self.models = ModelConfig(data_dir=store.data_dir)
        initialize_planning(store)
        self.flow = Flow(store, self.models)
        Thread(target=self.flow.run, name="flow-organizer", daemon=True).start()
        self.origins = {f"http://{host}:{self.server_port}" for host in (HOST, "localhost")}
        self.hosts = {urlsplit(origin).netloc for origin in self.origins}


    def server_close(self):
        self.flow.stop()
        super().server_close()


class Handler(BaseHTTPRequestHandler):
    server_version = "PersonalWorkbench"

    def log_message(self, format_string, *args):
        if len(args) >= 2 and str(args[1]).startswith("5"):
            super().log_message(format_string, *args)

    def do_GET(self):
        self.respond(self.read)

    def do_POST(self):
        self.respond(self.write, mutating=True)

    def respond(self, action, mutating=False):
        try:
            if self.headers.get("Host") not in self.server.hosts:
                raise WorkbenchError("请通过本机工作台地址访问。", 403)
            if mutating and self.headers.get("Origin") not in self.server.origins:
                raise WorkbenchError("请从工作台页面保存记录。", 403)
            action(urlsplit(self.path))
        except WorkbenchError as error:
            self.send_json({"error": str(error)}, error.status)
        except ModelError as error:
            self.send_json({"error": str(error)}, 400)
        except (BrokenPipeError, ConnectionResetError):
            pass
        except (OSError, UnicodeError, sqlite3.Error, subprocess.SubprocessError) as error:
            self.log_error("%r", error)
            self.send_json({"error": "本机文件或台账暂时无法操作，请稍后重试。"}, 503)

    def send_bytes(self, content, content_type, status=200, download=None):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(content)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Security-Policy", CSP)
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("X-Content-Type-Options", "nosniff")
        if download:
            self.send_header("Content-Disposition", f'attachment; filename="{download}"')
        self.end_headers()
        self.wfile.write(content)

    def send_json(self, payload, status=200):
        self.send_bytes(json.dumps(payload, ensure_ascii=False).encode("utf-8"),
                        "application/json; charset=utf-8", status)

    def read(self, url):
        if url.path in STATIC:
            path, content_type = STATIC[url.path]
            if not path.is_file():
                raise WorkbenchError("找不到文件。", 404)
            self.send_bytes(path.read_bytes(), content_type, download=path.name if path.suffix == ".zip" else None)
            return
        store = self.server.store
        if url.path == "/api/health":
            self.send_json({"app": APP_NAME, "version": APP_VERSION})
            return
        if url.path == "/api/guide":
            self.send_json({"markdown": (PROJECT_DIR / "快速上手.md").read_text(encoding="utf-8")})
            return
        if url.path == "/api/canvas":
            kind = parse_qs(url.query).get("kind", [""])[0]
            self.send_json(canvas_snapshot(store, kind))
            return
        if url.path == "/api/daily-report":
            day = parse_qs(url.query).get("day", [today()])[0]
            self.send_json(read_report(store, day))
            return
        if url.path == "/api/flow":
            self.send_json(self.server.flow.snapshot())
            return
        if url.path == "/api/flow/document":
            entry_id = parse_qs(url.query).get("id", [""])[0]
            content = self.server.flow.document(entry_id)
            self.send_bytes(content, "text/markdown; charset=utf-8", download=f"flow-{entry_id}.md")
            return
        if url.path == "/api/assistant/status":
            self.send_json(self.server.models.status())
            return
        if url.path == "/api/assistant/settings":
            self.send_json(self.server.models.settings())
            return
        if url.path == "/api/items":
            skill_path = PROJECT_DIR / "skills" / APP_NAME / "SKILL.md"
            items, board_order = store.snapshot()
            self.send_json({"items": items, "skill_path": str(skill_path), "board_order": board_order,
                            "idea_columns": IDEA_COLUMNS, "material_states": MATERIAL_STATES,
                            "task_quadrants": TASK_QUADRANTS, "vault": str(store.vault),
                            "vault_configured": store.vault_configured()})
            return
        if url.path == "/api/knowledge/notes":
            self.send_json(store.knowledge_notes())
            return
        if url.path == "/api/knowledge/read":
            relative = parse_qs(url.query).get("path", [""])[0]
            self.send_json({"markdown": store.knowledge_read(relative)})
            return
        if url.path == "/api/settings":
            self.send_json({"vault": store.vault_info(), "skill_path": str(PROJECT_DIR / "skills" / APP_NAME / "SKILL.md")})
            return
        parts = url.path.strip("/").split("/")
        if parts[:2] == ["api", "items"]:
            if len(parts) == 4 and parts[3] == "image":
                reference = parse_qs(url.query).get("path", [""])[0]
                path, content_type = store.image(parts[2], reference)
                self.send_bytes(path.read_bytes(), content_type)
                return
            if len(parts) == 3:
                item = store.get(parts[2])
                result = {"item": item}
                if item["kind"] == "share":
                    try:
                        result["article"] = store.article(item)
                    except WorkbenchError as error:
                        result["article_error"] = str(error)
                self.send_json(result)
                return
        raise WorkbenchError("找不到页面。", 404)

    def write(self, url):
        if self.headers.get_content_type() != "application/json":
            raise WorkbenchError("需要 JSON 请求。", 415)
        try:
            size = int(self.headers.get("Content-Length", "0"))
        except ValueError as error:
            raise WorkbenchError("请求长度无效。") from error
        if size <= 0 or size > MAX_REQUEST:
            raise WorkbenchError("记录大小超出限制。", 413)
        data = parse_json(self.rfile.read(size))
        flow = self.server.flow
        if url.path == "/api/canvas":
            self.send_json(update_canvas(self.server.store, data))
            return
        if url.path == "/api/daily-report":
            self.send_json(generate_report(self.server.store, self.server.models))
            return
        if url.path == "/api/flow":
            self.send_json(flow.capture(data), 201)
            return
        if url.path == "/api/flow/guide":
            self.send_json(flow.guide(data))
            return
        if url.path == "/api/flow/retry":
            flow.changed.set()
            self.send_json({"queued": True}, 202)
            return
        if url.path in ("/api/flow/idea", "/api/flow/knowledge"):
            self.send_json(flow.convert(data, url.path.rsplit("/", 1)[1], app_url(self.server.server_port)))
            return
        store = self.server.store
        if url.path == "/api/items":
            self.send_json({"item": store.save(data)})
            return
        if url.path == "/api/tasks/move":
            self.send_json({"item": store.move_task(data)})
            return
        if url.path == "/api/assistant":
            self.send_json(assistant_turn(store, self.server.models, data))
            return
        if url.path == "/api/assistant/settings":
            self.send_json(self.server.models.save_settings(data))
            flow.changed.set()
            return
        if url.path == "/api/assistant/settings/test":
            self.send_json(self.server.models.test_settings(data))
            return
        if url.path == "/api/assistant/settings/reset":
            self.send_json(self.server.models.reset_settings())
            flow.changed.set()
            return
        if url.path == "/api/ideas/preview":
            self.send_json({"rows": preview_ideas(store, data.get("text", ""), data.get("column"))})
            return
        if url.path == "/api/ideas/import":
            self.send_json(store.add_ideas(data.get("items")))
            return
        if url.path == "/api/ideas/edit":
            self.send_json({"items": store.edit_ideas(data.get("selection"), data.get("changes"))})
            return
        if url.path == "/api/knowledge/publish":
            self.send_json(store.publish_to_knowledge(data.get("id")))
            return
        if url.path == "/api/settings/vault":
            self.send_json(store.save_vault(data.get("vault")))
            return
        parts = url.path.strip("/").split("/")
        if len(parts) == 4 and parts[:2] == ["api", "items"] and parts[3] == "open":
            article_in_editor(store.article(store.get(parts[2]))["path"])
            self.send_json({"opened": True})
            return
        if len(parts) == 5 and parts[:2] == ["api", "items"] and parts[3] == "materials":
            if not parts[4].isdigit() or len(parts[4]) > 3:
                raise WorkbenchError("找不到这项素材。", 404)
            open_material(store.get(parts[2]), int(parts[4]))
            self.send_json({"opened": True})
            return
        raise WorkbenchError("找不到页面。", 404)


def parse_json(content):
    try:
        data = json.loads(content)
    except (ValueError, UnicodeError) as error:
        raise WorkbenchError("无法读取记录 JSON，请检查文件格式。") from error
    if not isinstance(data, dict):
        raise WorkbenchError("记录需要是一个 JSON 对象。")
    return data


def server_running(port):
    client = build_opener(ProxyHandler({}))
    try:
        with client.open(app_url(port) + "api/health", timeout=0.5) as response:
            payload = json.load(response)
            return isinstance(payload, dict) and payload.get("app") == APP_NAME
    except (OSError, ValueError):
        return False


def open_workbench(port, store):
    if not server_running(port):
        log_path = store.data_dir / "workbench.log"
        with log_path.open("ab") as log:
            process = subprocess.Popen(
                [sys.executable, "-B", str(Path(__file__).resolve()), "serve", "--port", str(port)],
                stdin=subprocess.DEVNULL, stdout=log, stderr=log, cwd=PROJECT_DIR, start_new_session=True,
            )
        for _ in range(35):
            if server_running(port):
                break
            if process.poll() is not None:
                raise WorkbenchError(f"启动失败。请查看 {log_path}。")
            time.sleep(0.1)
        else:
            raise WorkbenchError(f"工作台启动未就绪。请查看 {log_path}。")
    print(app_url(port), flush=True)
    if sys.platform == "darwin":
        subprocess.run(["open", app_url(port)], check=True)
    else:
        webbrowser.open(app_url(port))


def read_input(file, limit):
    source = nullcontext(sys.stdin.buffer) if file == "-" else Path(file).expanduser().open("rb")
    with source as stream:
        data = stream.read(limit + 1)
    if len(data) > limit:
        raise WorkbenchError("文件大小超出限制。", 413)
    return data


def main():
    parser = argparse.ArgumentParser(description="个人工作台的本机服务和记录入口")
    commands = parser.add_subparsers(dest="command", required=True)
    port = int(os.getenv("WORKBENCH_PORT", "8766"))
    for name in ("serve", "open"):
        command = commands.add_parser(name, help="运行本机服务" if name == "serve" else "在浏览器打开工作台")
        command.add_argument("--port", type=int, default=port)
    save = commands.add_parser("save", help="从 UTF-8 JSON 新增或更新记录")
    save.add_argument("--file", default="-", help="JSON 路径，默认为标准输入")
    save.add_argument("--markdown-file", help="待分享正文的 UTF-8 Markdown 路径")
    ideas = commands.add_parser("import-ideas", help="预览并批量录入选题")
    ideas.add_argument("--file", default="-", help="JSON、Markdown 或纯文本清单，默认为标准输入")
    ideas.add_argument("--apply", action="store_true", help="保存没有重复提示的有效选题")
    ideas.add_argument("--column", help="未填写时使用的栏目")
    listing = commands.add_parser("list", help="查找当前工作台记录")
    listing.add_argument("--kind", choices=STATES)
    listing.add_argument("--query")
    show = commands.add_parser("show", help="读回指定记录")
    show.add_argument("id")
    show.add_argument("--markdown", action="store_true")
    commands.add_parser("knowledge-notes", help="列出知识库已沉淀的笔记")
    commands.add_parser("info", help="显示当前台账和文章目录")
    args = parser.parse_args()

    try:
        store = Store()
        store.initialize()
        if args.command == "serve":
            with WorkbenchServer(args.port, store) as server:
                print(f"净弘工作台 · {app_url(server.server_port)}", flush=True)
                server.serve_forever()
            return 0
        if args.command == "open":
            open_workbench(args.port, store)
            return 0
        if args.command == "save":
            values = parse_json(read_input(args.file, MAX_REQUEST))
            if args.markdown_file:
                values["markdown"] = read_input(args.markdown_file, MAX_MARKDOWN).decode("utf-8")
            item = store.save(values)
            result = {"item": item, "url": item_url(port, item)}
            if item["kind"] == "share":
                result["path"] = str(store.local_article_path(item["article_path"]))
        elif args.command == "import-ideas":
            rows = preview_ideas(store, read_input(args.file, MAX_REQUEST).decode("utf-8-sig"), args.column)
            result = {"rows": rows}
            if args.apply:
                ready = [row["item"] for row in rows if "item" in row and not row["duplicate"]]
                batch = store.add_ideas(ready) if ready else {"saved": [], "skipped": []}
                issues = [row for row in rows if "error" in row or row["duplicate"]]
                result = {**batch, "needs_review": issues, "url": f"{app_url(port)}#idea"}
        elif args.command == "show":
            item = store.get(args.id)
            result = {"item": item, "url": item_url(port, item)}
            if item["kind"] == "share":
                result["path"] = str(store.local_article_path(item["article_path"]))
                if args.markdown:
                    result.update(store.article(item))
        elif args.command == "list":
            result = {"items": store.list(args.kind, args.query)}
        elif args.command == "knowledge-notes":
            result = store.knowledge_notes()
        else:
            result = {"database": str(store.database), "article_root": str(store.article_root), "url": app_url(port)}
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return 0
    except KeyboardInterrupt:
        return 0
    except (WorkbenchError, OSError, UnicodeError, sqlite3.Error, subprocess.SubprocessError) as error:
        print(json.dumps({"error": str(error)}, ensure_ascii=False), file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
