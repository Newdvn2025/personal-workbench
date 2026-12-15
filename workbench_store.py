import hashlib
import json
import os
import re
import sqlite3
import tempfile
import unicodedata
from contextlib import closing
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import urlsplit
from uuid import uuid4


PROJECT_DIR = Path(__file__).resolve().parent
MARKDOWN_LIBRARY = PROJECT_DIR / "data" / "articles"
ARTICLE_SERIES = Path("AI Knowledge OS") / "待分享"
DEFAULT_VAULT = Path.home() / "Obsidian-AI知识库示例"
KNOWLEDGE_DIR = Path("wiki")
LOCAL_ZONE = timezone(timedelta(hours=8))
MAX_MARKDOWN = 1_000_000
MAX_REQUEST = 2_000_000
ID_PATTERN = re.compile(r"[0-9a-f]{32}")
IMAGE_TYPES = {
    ".avif": "image/avif",
    ".gif": "image/gif",
    ".jpeg": "image/jpeg",
    ".jpg": "image/jpeg",
    ".png": "image/png",
    ".webp": "image/webp",
}
STATES = {
    "task": ("todo", "doing", "done"),
    "project": ("active", "paused", "done"),
    "share": ("draft", "revision", "published"),
    "idea": ("new", "selected", "archived"),
}
TASK_LANES = {"main": "主线", "side": "支线", "later": "稍后做", "spark": "灵感"}
TASK_QUADRANTS = {
    "urgent_important": "重要且紧急", "important": "重要不紧急",
    "urgent": "紧急不重要", "neither": "不紧急不重要",
}
TASK_BOARD_GROUPS = {
    "status": STATES["task"], "lane": tuple(TASK_LANES), "quadrant": (*TASK_QUADRANTS, "unassigned"),
}
IDEA_COLUMNS = (
    "AI 零基础启动线", "AI 自媒体线", "AI 做产品线", "AI 编程实战",
    "职场提效", "AIGC 视觉", "借助 AI 做项目变现",
)
MATERIAL_STATES = {"unreviewed": "未核对", "ready": "可写", "waiting": "等补素材"}
IDEA_TRIAGE_FIELDS = {"column", "priority", "material_status"}
IDEA_NOTES = {"experience": ("当时怎么做的", 12000), "progress": ("做到哪一步", 4000), "verification": ("写之前还要补什么", 4000)}
MAX_IDEA_BATCH = 250
COMMON_FIELDS = {"title": 140, "summary": 4000, "source": 2000, "agent": 80}
EXTRA_FIELDS = {
    "task": {"lane", "quadrant", "next_step", "start_date", "end_date", "project_id", "idea_id"},
    "project": {"next_step"},
    "share": {"project_id", "idea_id", "knowledge_published", "knowledge_path", "markdown", "markdown_hash", "article_path"},
    "idea": {"project_id", "materials"} | IDEA_TRIAGE_FIELDS | IDEA_NOTES.keys(),
}


class WorkbenchError(Exception):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


def timestamp():
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds")


def scheduled_date(value, field):
    if value is None or value == "":
        return None
    try:
        if isinstance(value, str) and re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", value):
            return date.fromisoformat(value).isoformat()
    except ValueError:
        pass
    raise WorkbenchError(f"{field}请填写有效日期，格式为 YYYY-MM-DD。")


def string(value, field, limit, required=False):
    if not isinstance(value, str) or len(value) > limit or "\x00" in value:
        raise WorkbenchError(f"{field} 需要是 {limit} 字以内的文本。")
    value = value.strip()
    if required and not value:
        raise WorkbenchError(f"请填写{field}。")
    return value


def title_key(title):
    normalized = unicodedata.normalize("NFKC", title).casefold()
    return "title:" + " ".join(normalized.split())


def idea_column(value):
    if value is None or value == "":
        return None
    text = string(value, "知识库栏目", 80).strip("【】[]")
    key = title_key(text).replace(" ", "")
    for column in IDEA_COLUMNS:
        if title_key(column).replace(" ", "") == key:
            return column
    raise WorkbenchError(f"未识别栏目「{text}」，请选择已有栏目。")


def idea_materials(materials):
    if not isinstance(materials, list) or len(materials) > 40:
        raise WorkbenchError("素材需要是列表，每条选题最多 40 项。")
    normalized = []
    for entry in materials:
        if not isinstance(entry, dict) or entry.keys() - {"name", "reference"}:
            raise WorkbenchError("每条素材需要填写名称和地址。")
        name = string(entry.get("name", ""), "素材名称", 120, required=True)
        reference = string(entry.get("reference", ""), "素材地址", 2000, required=True)
        try:
            url = urlsplit(reference)
            if url.scheme and (url.scheme not in ("http", "https") or not url.hostname or url.username or url.password):
                raise ValueError()
            if not url.scheme and reference.startswith("//"):
                raise ValueError()
        except ValueError as error:
            raise WorkbenchError("素材地址须为本地路径或有效的 HTTP、HTTPS 链接。") from error
        normalized.append({"name": name, "reference": reference})
    return normalized


def checked_boolean(value, name):
    if not isinstance(value, bool):
        raise WorkbenchError(f"{name}需要是 true 或 false。")
    return value


def file_revision(content):
    return hashlib.sha256(content).hexdigest()


def replace_file(path, content, create=False):
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, temporary = tempfile.mkstemp(prefix=".workbench-", dir=path.parent)
    try:
        with os.fdopen(fd, "wb") as output:
            output.write(content)
            output.flush()
            os.fsync(output.fileno())
        if create:
            os.link(temporary, path)
        else:
            os.chmod(temporary, path.stat().st_mode & 0o777)
            os.replace(temporary, path)
    finally:
        Path(temporary).unlink(missing_ok=True)


class Store:
    def __init__(self, data_dir=None, article_root=None):
        self.data_dir = Path(data_dir or os.getenv("WORKBENCH_DATA_DIR") or PROJECT_DIR / "data").expanduser().resolve()
        self.article_root = Path(article_root or os.getenv("WORKBENCH_ARTICLE_ROOT") or MARKDOWN_LIBRARY).expanduser().resolve()
        self.database = self.data_dir / "workbench.sqlite3"
        self.vault = self._load_vault()

    def _load_vault(self):
        """vault 路径优先级：设置文件 > 环境变量 > 默认值。"""
        configured = self.data_dir / "knowledge.json"
        if configured.is_file():
            try:
                data = json.loads(configured.read_text(encoding="utf-8"))
                if isinstance(data.get("vault"), str) and data["vault"].strip():
                    return Path(data["vault"]).expanduser().resolve()
            except (OSError, ValueError, UnicodeError):
                pass
        return Path(os.getenv("WORKBENCH_VAULT") or DEFAULT_VAULT).expanduser().resolve()

    def save_vault(self, value):
        path = string(value, "知识库路径", 2000, required=True).strip()
        vault = Path(path).expanduser().resolve()
        if not vault.is_dir():
            raise WorkbenchError("找不到这个目录，请先确认知识库路径存在。")
        self.data_dir.mkdir(parents=True, exist_ok=True)
        replace_file(self.data_dir / "knowledge.json",
                     json.dumps({"vault": str(vault)}, ensure_ascii=False).encode("utf-8"),
                     create=not (self.data_dir / "knowledge.json").exists())
        self.vault = vault
        return self.vault_info()

    def vault_info(self):
        return {"vault": str(self.vault), "configured": self.vault_configured(),
                "default": str(DEFAULT_VAULT)}

    def initialize(self):
        self.data_dir.mkdir(parents=True, exist_ok=True)
        with closing(self.connect()) as connection:
            connection.execute("PRAGMA journal_mode = WAL")
            connection.execute("""
                CREATE TABLE IF NOT EXISTS items (
                    id TEXT PRIMARY KEY,
                    kind TEXT NOT NULL,
                    lookup_key TEXT NOT NULL,
                    payload TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    revision INTEGER NOT NULL,
                    UNIQUE (kind, lookup_key)
                )
            """)
            connection.execute("""
                CREATE TABLE IF NOT EXISTS task_board_order (
                    mode TEXT NOT NULL,
                    task_id TEXT NOT NULL REFERENCES items(id),
                    position INTEGER NOT NULL,
                    PRIMARY KEY (mode, task_id)
                )
            """)
            connection.commit()

    def connect(self):
        connection = sqlite3.connect(self.database, timeout=10)
        connection.row_factory = sqlite3.Row
        return connection

    @staticmethod
    def record(row):
        item = json.loads(row["payload"])
        item.update({key: row[key] for key in ("id", "kind", "created_at", "updated_at", "revision")})
        return item

    def list(self, kind=None, query=None):
        statement = "SELECT * FROM items ORDER BY updated_at DESC, id"
        args = ()
        if kind:
            statement = "SELECT * FROM items WHERE kind = ? ORDER BY updated_at DESC, id"
            args = (kind,)
        with closing(self.connect()) as connection:
            items = [self.record(row) for row in connection.execute(statement, args)]
        if query:
            words = query.casefold().split()
            fields = ("title", "summary", "source", "agent", "next_step", "column", *IDEA_NOTES)
            items = [item for item in items if all(word in " ".join(
                [item.get(field) or "" for field in fields] + [entry["name"] for entry in item.get("materials", [])]
            ).casefold() for word in words)]
        return items

    def snapshot(self):
        with closing(self.connect()) as connection:
            connection.execute("BEGIN")
            items = [self.record(row) for row in connection.execute("SELECT * FROM items ORDER BY updated_at DESC, id")]
            orders = {mode: {} for mode in TASK_BOARD_GROUPS}
            for entry in connection.execute("SELECT mode, task_id, position FROM task_board_order"):
                if entry["mode"] in orders:
                    orders[entry["mode"]][entry["task_id"]] = entry["position"]
        return items, orders

    @staticmethod
    def row_by_id(connection, item_id):
        if not isinstance(item_id, str) or not ID_PATTERN.fullmatch(item_id):
            raise WorkbenchError("记录不存在。", 404)
        row = connection.execute("SELECT * FROM items WHERE id = ?", (item_id,)).fetchone()
        if row is None:
            raise WorkbenchError("记录不存在。", 404)
        return row

    def get(self, item_id):
        with closing(self.connect()) as connection:
            return self.record(self.row_by_id(connection, item_id))

    def local_article_path(self, value):
        candidate = Path(string(str(value) if isinstance(value, Path) else value,
                                "文章路径", 2000, required=True)).expanduser()
        path = (self.article_root / candidate).resolve()
        if not path.is_relative_to(self.article_root) or path.suffix.lower() != ".md":
            raise WorkbenchError("请选择 Markdown 内容库内的 .md 文件。")
        return path

    @staticmethod
    def read_markdown(path):
        try:
            if not path.is_file():
                raise WorkbenchError("找不到文章文件，请检查文件是否已移动。", 404)
            with path.open("rb") as article:
                content = article.read(MAX_MARKDOWN + 1)
            if len(content) > MAX_MARKDOWN:
                raise WorkbenchError("Markdown 文件超过 1 MB。", 413)
            return content, content.decode("utf-8")
        except UnicodeDecodeError as error:
            raise WorkbenchError("请将 Markdown 文件保存为 UTF-8。") from error

    def article(self, item):
        if item["kind"] != "share":
            raise WorkbenchError("这条记录没有 Markdown 文章。", 404)
        path = self.local_article_path(item["article_path"])
        content, markdown = self.read_markdown(path)
        return {"markdown": markdown, "markdown_hash": file_revision(content), "path": str(path)}

    def image(self, item_id, reference):
        item = self.get(item_id)
        if item["kind"] != "share" or not reference:
            raise WorkbenchError("找不到配图。", 404)
        folder = self.local_article_path(item["article_path"]).parent
        image_path = (folder / reference).resolve()
        image_type = IMAGE_TYPES.get(image_path.suffix.lower())
        if not image_type or not image_path.is_relative_to(folder) or not image_path.is_file():
            raise WorkbenchError("找不到配图。", 404)
        if image_path.stat().st_size > 20_000_000:
            raise WorkbenchError("配图超过 20 MB。", 413)
        return image_path, image_type

    def prepare_article(self, item, values, item_id, creating):
        article_text = values.get("markdown")
        if "markdown" in values and (not isinstance(article_text, str) or "\x00" in article_text):
            raise WorkbenchError("文章内容需要是 Markdown 文本。")
        content = article_text.encode("utf-8") if article_text is not None else None
        if content is not None and len(content) > MAX_MARKDOWN:
            raise WorkbenchError("Markdown 文件超过 1 MB。", 413)

        if "article_path" in values:
            path = self.local_article_path(values["article_path"])
            if not creating:
                if path != self.local_article_path(item["article_path"]):
                    raise WorkbenchError("已有文章关联了一个 Markdown 文件。")
            else:
                if content is not None:
                    raise WorkbenchError("请选择写入新草稿或关联已有 Markdown 文件。")
                self.read_markdown(path)
                item["article_path"] = path.relative_to(self.article_root).as_posix()
                return None

        if creating:
            slug = re.sub(r"[^\w\-]+", "-", unicodedata.normalize("NFKC", item["title"]))
            slug = slug.strip("-_")[:38] or "文章"
            day = datetime.now(LOCAL_ZONE).date().isoformat()
            path = self.local_article_path(ARTICLE_SERIES / f"{day}-{slug}-{item_id[:8]}" / "正文.md")
            item["article_path"] = path.relative_to(self.article_root).as_posix()
            if content is None:
                title = " ".join(item["title"].splitlines())
                summary = item.get("summary", "")
                content = f"# {title}\n\n{summary}\n".encode("utf-8")
            return path, None, content

        if content is None:
            return None
        path = self.local_article_path(item["article_path"])
        previous, _ = self.read_markdown(path)
        if content == previous:
            return None
        if values.get("markdown_hash") != file_revision(previous):
            raise WorkbenchError("Markdown 已存在或已被修改。请读回当前文章，再保存修订。", 409)
        return path, previous, content

    def save(self, values):
        with closing(self.connect()) as connection:
            connection.execute("BEGIN IMMEDIATE")
            result, article_write = self.write_record(connection, values)
            self.commit(connection, article_write)
            return result

    def write_record(self, connection, values):
        if not isinstance(values, dict):
            raise WorkbenchError("记录需要是一个 JSON 对象。")
        row = self.match(connection, values)
        if row and values.get("create_only"):
            raise WorkbenchError("已有同名记录，请打开那条记录编辑。", 409)
        old_item = json.loads(row["payload"]) if row else {}
        kind = row["kind"] if row else values.get("kind")
        if not isinstance(kind, str) or kind not in STATES or values.get("kind", kind) != kind:
            raise WorkbenchError("请选择任务、项目、待分享文章或选题。")
        expected = values.get("revision")
        if expected is not None and (not row or row["revision"] != expected):
            raise WorkbenchError("记录刚有更新。请重新打开后再保存。", 409)

        item = self.merge(connection, kind, old_item, values)
        item_id = row["id"] if row else uuid4().hex
        article_write = self.prepare_article(item, values, item_id, not row) if kind == "share" else None
        key = self.lookup_key(values, row, item["title"])
        if row and item == old_item and not article_write and key == row["lookup_key"]:
            return self.record(row), None
        now = timestamp()
        payload = json.dumps(item, ensure_ascii=False)
        try:
            if row:
                connection.execute("""
                    UPDATE items SET lookup_key = ?, payload = ?, updated_at = ?, revision = revision + 1
                    WHERE id = ?
                """, (key, payload, now, item_id))
            else:
                connection.execute("INSERT INTO items VALUES (?, ?, ?, ?, ?, ?, 1)",
                                   (item_id, kind, key, payload, now, now))
        except sqlite3.IntegrityError as error:
            raise WorkbenchError("已有同名记录，请打开那条记录编辑。", 409) from error
        if kind == "share" and item["idea_id"] and item["idea_id"] != old_item.get("idea_id"):
            self.select_idea(connection, item["idea_id"], now)
        if kind == "task" and row:
            changed_groups = [(mode, item_id) for mode in TASK_BOARD_GROUPS if item.get(mode) != old_item.get(mode)]
            connection.executemany("DELETE FROM task_board_order WHERE mode = ? AND task_id = ?", changed_groups)
        return self.record(self.row_by_id(connection, item_id)), article_write

    def move_task(self, values):
        mode = values.get("mode")
        group = values.get("group")
        if not isinstance(mode, str) or mode not in TASK_BOARD_GROUPS or group not in TASK_BOARD_GROUPS[mode]:
            raise WorkbenchError("请选择这张看板上的有效分组。")
        item_id = values.get("id")
        before = values.get("before")
        revision = values.get("revision")
        with closing(self.connect()) as connection:
            connection.execute("BEGIN IMMEDIATE")
            moved, _ = self.write_record(connection, {"id": item_id, "kind": "task", "revision": revision,
                                                      mode: None if group == "unassigned" else group})
            peers = [self.record(row) for row in connection.execute("""
                SELECT * FROM items WHERE kind = 'task' AND id != ? ORDER BY updated_at DESC, id
            """, (item_id,))]
            peers = [peer for peer in peers if (peer.get(mode) or "unassigned") == group]
            ranks = {entry["task_id"]: entry["position"] for entry in connection.execute("""
                SELECT task_id, position FROM task_board_order WHERE mode = ?
            """, (mode,))}
            status = {"doing": 0, "todo": 1, "done": 2}
            peers.sort(key=lambda peer: (ranks.get(peer["id"], float("inf")), status[peer["status"]],
                                         peer.get("end_date") or peer.get("start_date") or "9999"))
            ordered = [peer["id"] for peer in peers]
            if before is not None and before not in ordered:
                raise WorkbenchError("目标卡片的位置已变化，请刷新后重试。", 409)
            ordered.insert(ordered.index(before) if before is not None else len(ordered), item_id)
            connection.executemany("""
                INSERT INTO task_board_order (mode, task_id, position) VALUES (?, ?, ?)
                ON CONFLICT (mode, task_id) DO UPDATE SET position = excluded.position
            """, [(mode, task_id, index) for index, task_id in enumerate(ordered)])
            connection.commit()
        return moved

    def add_ideas(self, entries):
        if not isinstance(entries, list) or not entries or len(entries) > MAX_IDEA_BATCH:
            raise WorkbenchError(f"每批请选择 1 至 {MAX_IDEA_BATCH} 条选题。")
        saved, skipped = [], []
        with closing(self.connect()) as connection:
            connection.execute("BEGIN IMMEDIATE")
            titles = {title_key(json.loads(row["payload"])["title"]): row["id"]
                      for row in connection.execute("SELECT id, payload FROM items WHERE kind = 'idea'")}
            for entry in entries:
                if not isinstance(entry, dict) or entry.get("kind", "idea") != "idea" or "id" in entry or "key" in entry:
                    raise WorkbenchError("批量录入接收新的选题。已有选题可以使用批量编辑。")
                title = string(entry.get("title", ""), "标题", COMMON_FIELDS["title"], required=True)
                key = title_key(title)
                if key in titles:
                    skipped.append({"title": title, "id": titles[key]})
                    continue
                item, _ = self.write_record(connection, {**entry, "kind": "idea", "create_only": True})
                titles[key] = item["id"]
                saved.append(item)
            connection.commit()
        return {"saved": saved, "skipped": skipped}

    def edit_ideas(self, selection, changes):
        if not isinstance(changes, dict) or not changes or changes.keys() - IDEA_TRIAGE_FIELDS:
            raise WorkbenchError("请选择要批量修改的栏目、星标或素材状态。")
        if not isinstance(selection, list) or not selection or len(selection) > MAX_IDEA_BATCH:
            raise WorkbenchError(f"每次请选择 1 至 {MAX_IDEA_BATCH} 条选题。")
        updated = []
        with closing(self.connect()) as connection:
            connection.execute("BEGIN IMMEDIATE")
            ids = set()
            for entry in selection:
                if not isinstance(entry, dict) or not isinstance(entry.get("id"), str) or not isinstance(entry.get("revision"), int):
                    raise WorkbenchError("请选择需要修改的选题。")
                item_id = entry["id"]
                if item_id in ids:
                    continue
                ids.add(item_id)
                item, _ = self.write_record(connection, {"id": item_id, "kind": "idea", "revision": entry["revision"], **changes})
                updated.append(item)
            connection.commit()
        return updated

    @staticmethod
    def match(connection, values):
        if "id" in values:
            return Store.row_by_id(connection, values["id"])
        kind = values.get("kind")
        if not isinstance(kind, str) or kind not in STATES:
            raise WorkbenchError("请选择任务、项目、待分享文章或选题。")
        title = string(values.get("title", ""), "标题", COMMON_FIELDS["title"], required=True)
        key = Store.lookup_key(values, None, title)
        return connection.execute("SELECT * FROM items WHERE kind = ? AND lookup_key = ?", (kind, key)).fetchone()

    @staticmethod
    def lookup_key(values, row, title):
        if "key" in values:
            return "key:" + string(values["key"], "记录键", 300, required=True)
        if row and row["lookup_key"].startswith("key:"):
            return row["lookup_key"]
        return title_key(title)

    def related_item(self, connection, item_id, kind, message):
        if item_id is None:
            return None
        row = self.row_by_id(connection, item_id)
        if row["kind"] != kind:
            raise WorkbenchError(message)
        return self.record(row)

    def select_idea(self, connection, idea_id, now):
        row = self.row_by_id(connection, idea_id)
        idea = json.loads(row["payload"])
        if idea["status"] == "new":
            idea["status"] = "selected"
            connection.execute("""
                UPDATE items SET payload = ?, updated_at = ?, revision = revision + 1 WHERE id = ?
            """, (json.dumps(idea, ensure_ascii=False), now, idea_id))

    def merge(self, connection, kind, old_item, values):
        known = COMMON_FIELDS.keys() | EXTRA_FIELDS[kind] | {"id", "kind", "status", "key", "revision", "create_only"}
        unexpected = values.keys() - known
        if unexpected:
            raise WorkbenchError(f"不支持的字段：{', '.join(sorted(unexpected))}。")
        item = old_item.copy()
        for field, limit in COMMON_FIELDS.items():
            item[field] = string(values.get(field, item.get(field, "")), "标题" if field == "title" else field,
                                 limit, required=field == "title")
        status = values.get("status", item.get("status", STATES[kind][0]))
        if status not in STATES[kind]:
            raise WorkbenchError("状态与记录类型不匹配。")
        item["status"] = status
        if kind in ("task", "project"):
            item["next_step"] = string(values.get("next_step", item.get("next_step", "")), "下一步", 2000)
        if kind == "task":
            lane = values.get("lane", item.get("lane", "side"))
            if not isinstance(lane, str) or lane not in TASK_LANES:
                raise WorkbenchError("请选择主线、支线、稍后做或灵感。")
            item["lane"] = lane
            quadrant = values.get("quadrant", item.get("quadrant"))
            if quadrant is not None and (not isinstance(quadrant, str) or quadrant not in TASK_QUADRANTS):
                raise WorkbenchError("请选择有效的任务象限。")
            item["quadrant"] = quadrant
            start = scheduled_date(values.get("start_date", item.get("start_date")), "开始日期")
            end = scheduled_date(values.get("end_date", item.get("end_date")), "结束日期")
            if start and end and start > end:
                raise WorkbenchError("结束日期需要在开始日期当天或之后。")
            item["start_date"], item["end_date"] = start, end
            item["completed_at"] = (old_item.get("completed_at") or timestamp()) if status == "done" else None
        if kind == "idea":
            for name, (label, limit) in IDEA_NOTES.items():
                item[name] = string(values.get(name, item.get(name, "")), label, limit)
            item["column"] = idea_column(values.get("column", item.get("column")))
            item["priority"] = checked_boolean(values.get("priority", item.get("priority", False)), "优先写")
            material_status = values.get("material_status", item.get("material_status", "unreviewed"))
            if not isinstance(material_status, str) or material_status not in MATERIAL_STATES:
                raise WorkbenchError("请选择有效的素材状态。")
            item["material_status"] = material_status
            item["materials"] = idea_materials(values.get("materials", item.get("materials", [])))
        if kind == "share":
            published = values.get("knowledge_published", item.get("knowledge_published", False))
            if not isinstance(published, bool):
                raise WorkbenchError("知识库发布标记需要是 true 或 false。")
            item["knowledge_published"] = published
            knowledge_path = values.get("knowledge_path", item.get("knowledge_path"))
            if knowledge_path is not None:
                item["knowledge_path"] = string(knowledge_path, "知识库路径", 2000)
        if kind in ("share", "task"):
            item["idea_id"] = values.get("idea_id", item.get("idea_id"))
        if kind in ("share", "idea", "task"):
            idea = self.related_item(connection, item.get("idea_id"), "idea", "请选择一条选题记录。")
            project_id = values.get("project_id", item.get("project_id")) or (idea or {}).get("project_id")
            self.related_item(connection, project_id, "project", "请选择一条项目记录。")
            item["project_id"] = project_id
        return item

    @staticmethod
    def commit(connection, article_write):
        if not article_write:
            connection.commit()
            return
        path, previous, content = article_write
        if previous is not None and path.read_bytes() != previous:
            raise WorkbenchError("Markdown 刚被修改。请读回当前文章，再保存修订。", 409)
        replace_file(path, content, create=previous is None)
        try:
            connection.commit()
        except BaseException:
            if path.is_file() and path.read_bytes() == content:
                if previous is None:
                    path.unlink()
                    path.parent.rmdir()
                else:
                    replace_file(path, previous)
            raise

    # ---- 知识库（Obsidian vault） ----

    def vault_configured(self):
        return self.vault.is_dir() and (self.vault / "CLAUDE.md").is_file()

    def knowledge_target(self, item):
        """算出这篇 share 沉淀进 vault 的目标文件名。"""
        slug = re.sub(r"[^\w\-]+", "-", unicodedata.normalize("NFKC", item["title"]))
        slug = slug.strip("-_")[:60] or "笔记"
        return self.vault / KNOWLEDGE_DIR / f"{slug}.md"

    def publish_to_knowledge(self, item_id):
        """把待分享文章沉淀进 Obsidian vault 的 wiki/，并回写台账。

        只做可回滚动作：在 vault 里新建/覆盖这篇对应的 .md，不删除任何东西。
        内容不可变原则只约束 raw/，这里写入 wiki/ 是 AI 的加工区，允许覆盖更新。
        """
        item = self.get(item_id)
        if item["kind"] != "share":
            raise WorkbenchError("这条记录没有可沉淀的文章。", 404)
        if not self.vault_configured():
            raise WorkbenchError("找不到知识库。请确认知识库目录存在且包含 CLAUDE.md。", 404)
        article = self.article(item)
        target = self.knowledge_target(item)
        content = article["markdown"].encode("utf-8")
        replace_file(target, content, create=not target.is_file())
        relative = target.relative_to(self.vault).as_posix()
        # 回写台账：标记已发布 + 记录沉淀路径
        self.save({"id": item_id, "kind": "share", "knowledge_published": True,
                   "knowledge_path": relative, "revision": item["revision"]})
        return {"path": relative, "vault": str(self.vault)}

    def knowledge_notes(self):
        """只读列出 vault 里已沉淀的笔记（wiki/ 及其子目录）。"""
        if not self.vault.is_dir():
            raise WorkbenchError("找不到知识库目录，请先配置知识库路径。", 404)
        root = self.vault / KNOWLEDGE_DIR
        notes = []
        if root.is_dir():
            for path in sorted(root.rglob("*.md")):
                try:
                    text = path.read_text(encoding="utf-8")
                except (OSError, UnicodeError):
                    continue
                title = path.stem
                for line in text.splitlines():
                    if line.startswith("# "):
                        title = line[2:].strip() or title
                        break
                notes.append({
                    "name": path.name,
                    "title": title,
                    "path": path.relative_to(self.vault).as_posix(),
                    "size": path.stat().st_size,
                    "modified": datetime.fromtimestamp(path.stat().st_mtime, LOCAL_ZONE).isoformat(timespec="minutes"),
                })
        return {"vault": str(self.vault), "configured": self.vault_configured(), "notes": notes}

    def knowledge_read(self, relative):
        """读取 vault 里的一篇笔记（只读）。"""
        if not self.vault.is_dir():
            raise WorkbenchError("找不到知识库目录。", 404)
        path = (self.vault / relative).resolve()
        if not path.is_relative_to(self.vault) or path.suffix.lower() != ".md" or not path.is_file():
            raise WorkbenchError("找不到这篇知识库笔记。", 404)
        return self.read_markdown(path)[1]
