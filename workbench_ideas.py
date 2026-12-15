import json
import re
import unicodedata
from contextlib import closing
from difflib import SequenceMatcher
from pathlib import Path
from urllib.parse import urlsplit

from workbench_store import (COMMON_FIELDS, EXTRA_FIELDS, MAX_IDEA_BATCH, MAX_REQUEST,
                             WorkbenchError, idea_column, string, title_key)


ALIASES = {
    "标题": "title", "选题": "title", "选题标题": "title", "准备讲什么": "summary", "分享角度": "summary",
    "摘要": "summary", "栏目": "column", "知识库栏目": "column", "优先写": "priority", "优先级": "priority", "星标": "priority",
    "素材状态": "material_status", "等补素材": "waiting", "素材": "materials", "资料": "materials", "来源": "source",
    "复盘笔记": "experience", "当时怎么做的": "experience", "做到哪一步": "progress", "进展": "progress",
    "写之前还要补什么": "verification", "待核验项": "verification", "待核实": "verification", "状态": "status",
}
ALLOWED = (COMMON_FIELDS.keys() | EXTRA_FIELDS["idea"] | {"kind", "status"})
FORMS = {"待筛选": "new", "已选用": "selected", "已归档": "archived"}
MATERIAL_FORMS = {"未核对": "unreviewed", "可写": "ready", "可直接写": "ready", "等补素材": "waiting", "待补素材": "waiting"}
MARKUP = re.compile(r"^\s*(?:(?:[-*+]|#{1,6}|\d+[.、)）])\s*|(?:\[\s\]|\[x\])\s+)+", re.I)
PREFIX = re.compile(r"^(?:【([^】]+)】|\[([^\]]+)\])\s*")


def as_bool(value):
    if isinstance(value, bool):
        return value
    if isinstance(value, str):
        text = value.strip().casefold()
        if text in {"是", "true", "1", "优先写", "优先", "高", "首批", "★", "⭐", "yes", "等补素材"}:
            return True
        if text in {"", "否", "false", "0", "普通", "no", "—", "-"}:
            return False
    raise WorkbenchError("星标和等补素材请用是、否或布尔值填写。")


def split_prefix(text):
    match = PREFIX.match(text)
    if not match:
        return None, "", text
    prefix = match[1] or match[2]
    parts = re.split(r"[·・‧]", prefix, maxsplit=1)
    main = parts[0].strip()
    detail = parts[1].strip() if len(parts) == 2 else ""
    try:
        return idea_column(main), detail, text[match.end():]
    except WorkbenchError:
        return None, "", text


def material_name(reference):
    url = urlsplit(reference)
    if url.hostname and url.hostname.casefold() in ("github.com", "www.github.com"):
        return "GitHub 仓库"
    if url.hostname:
        return f"网页 · {url.hostname}"
    path = Path(reference)
    if "发布回写" in path.stem:
        return "提审记录"
    if "验证结果" in path.stem:
        return "测试记录"
    if path.suffix.lower() in (".mp4", ".mov", ".webm", ".m4v"):
        return f"视频 · {path.stem}"[:120]
    if path.name.lower() == "readme.md":
        return f"{path.parent.name}说明"[:120]
    return (path.stem or "本机路径")[:120]


def material_list(text, existing_only=False):
    if not isinstance(text, str):
        return text
    result = []
    seen = set()
    for segment in re.split(r"[\n；;]|<br\s*/?>", text, flags=re.I):
        segment = segment.strip()
        if not segment:
            continue
        markdown = re.fullmatch(r"\[([^\]]+)\]\((.+)\)", segment)
        named = re.fullmatch(r"(.+?)\s*[：:—]\s*(https?://\S+|[~/].+)", segment)
        if markdown:
            name, reference = markdown.groups()
        elif re.match(r"^(?:https?://|/|~/)", segment):
            name, reference = "", segment
        elif named:
            name, reference = named.groups()
        elif existing_only:
            continue
        else:
            raise WorkbenchError("素材可以写成 Markdown 链接、名称加地址，或直接填本机路径。")
        if reference in seen:
            continue
        try:
            result.append({"name": name.strip() or material_name(reference), "reference": reference.strip()})
            seen.add(reference)
        except ValueError as error:
            raise WorkbenchError("素材中有无效的链接。") from error
    return result


def table_cells(line):
    return [cell.replace(r"\|", "|").strip() for cell in re.split(r"(?<!\\)\|", line.strip().strip("|"))]


def parse_table(lines):
    for index, line in enumerate(lines[:-1]):
        headers = [ALIASES.get(cell, cell) for cell in table_cells(line)]
        if "title" not in headers or "|" not in line or not re.fullmatch(r"[|\s:-]+", lines[index + 1]):
            continue
        records = []
        for body in lines[index + 2:]:
            if "|" not in body or not body.strip():
                break
            cells = table_cells(body)
            records.append({key: value for key, value in zip(headers, cells) if key in ALLOWED or key == "waiting"})
        return records
    return None


def parse_pasted_list(text):
    lines = text.splitlines()
    table = parse_table(lines)
    if table is not None:
        return table
    rows = []
    group = None
    for line in lines:
        content = MARKUP.sub("", line).strip().strip("*").strip()
        if not content:
            continue
        field = re.match(r"^([^：:]{1,16})[：:]\s*(.+)$", content)
        key = ALIASES.get(field[1].strip(" *")) if field else None
        if key and key != "title" and rows:
            rows[-1][key] = field[2]
            continue
        try:
            group = idea_column(content)
            continue
        except WorkbenchError:
            pass
        row = {"title": field[2] if key == "title" else content}
        if group:
            row["column"] = group
        rows.append(row)
    return rows


def parse_batch(text):
    text = string(text, "批量录入内容", MAX_REQUEST, required=True).lstrip("\ufeff")
    fence = re.fullmatch(r"```(?:json|markdown|md|text)?\s*\n(.*)\n```", text, re.S | re.I)
    if fence:
        text = fence[1].strip()
    if text.startswith("{") or re.match(r'^\[\s*(?:[{"\]])', text):
        try:
            rows = json.loads(text)
        except ValueError as error:
            raise WorkbenchError("这份 JSON 还无法读入，请检查括号和逗号。") from error
        if isinstance(rows, dict):
            rows = rows.get("items", rows.get("ideas", [rows]))
    else:
        rows = parse_pasted_list(text)
    if not isinstance(rows, list) or not 1 <= len(rows) <= MAX_IDEA_BATCH:
        raise WorkbenchError(f"请提供 1 至 {MAX_IDEA_BATCH} 条选题。")
    return rows


def idea_entry(raw):
    if isinstance(raw, str):
        raw = {"title": raw}
    if not isinstance(raw, dict):
        raise WorkbenchError("每条选题需要一个标题。")
    values = {ALIASES.get(key, key): value for key, value in raw.items() if value is not None and value != ""}
    if values.get("kind", "idea") != "idea" or values.keys() - (ALLOWED | {"waiting"}):
        raise WorkbenchError("批量录入仅接收选题字段。")
    title = string(values.get("title", ""), "标题", 180, required=True)
    if title.startswith(("★", "⭐")):
        values.setdefault("priority", True)
        title = title.lstrip("★⭐ \ufe0f")
    inferred, detail, rest = split_prefix(title)
    if inferred:
        title = rest
        values.setdefault("column", inferred)
        if detail:
            values["summary"] = f"【{detail}】{values.get('summary', '')}"
    if title.startswith(("★", "⭐")):
        values.setdefault("priority", True)
        title = title.lstrip("★⭐ \ufe0f")
    values["title"] = title
    if "priority" in values:
        values["priority"] = as_bool(values["priority"])
    if as_bool(values.pop("waiting", False)):
        values["material_status"] = "waiting"
    if "material_status" in values:
        value = values["material_status"]
        values["material_status"] = MATERIAL_FORMS.get(value, value) if isinstance(value, str) else value
    if "status" in values and isinstance(values["status"], str):
        values["status"] = FORMS.get(values["status"], values["status"])
    if "materials" in values:
        values["materials"] = material_list(values["materials"])
    return values


def compact_title(title):
    return "".join(character.casefold() for character in unicodedata.normalize("NFKC", title) if character.isalnum())


def similar_titles(title, candidates):
    needle = compact_title(title)
    grams = {needle[i:i+2] for i in range(len(needle) - 1)}
    matches = []
    for candidate in candidates:
        compact, other_grams, reference = candidate
        if compact == needle:
            matches.append((1, reference))
        elif min(len(compact), len(needle)) >= 6 and len(grams & other_grams) >= max(3, int(len(grams) * .4)):
            score = SequenceMatcher(None, needle, compact, autojunk=False).ratio()
            if score >= .82:
                matches.append((score, reference))
    return [reference for _, reference in sorted(matches, key=lambda entry: entry[0], reverse=True)[:3]]


def preview_ideas(store, text, default_column=None):
    default_column = idea_column(default_column)
    existing = {title_key(item["title"]): {"title": item["title"], "id": item["id"]} for item in store.list("idea")}
    near = []

    def track(reference):
        label = compact_title(reference["title"])
        near.append((label, {label[i:i+2] for i in range(len(label) - 1)}, reference))

    for reference in existing.values():
        track(reference)
    preview = []
    with closing(store.connect()) as connection:
        for index, raw in enumerate(parse_batch(text), start=1):
            entry = {"row": index, "duplicates": [], "warnings": [], "duplicate": ""}
            try:
                values = idea_entry(raw)
                entry["title"] = values["title"]
                try:
                    values["column"] = idea_column(values.get("column")) or default_column
                except WorkbenchError as error:
                    entry["warnings"].append(str(error))
                    values["column"] = default_column
                values = store.merge(connection, "idea", {}, values)
                title = values["title"]
                key = title_key(title)
                entry["item"] = values
                if key in existing:
                    entry.update(duplicate="exact", duplicates=[existing[key]])
                else:
                    possible = similar_titles(title, near)
                    if possible:
                        entry.update(duplicate="similar", duplicates=possible)
                    existing[key] = {"title": title, "row": index}
                    track(existing[key])
            except WorkbenchError as error:
                entry["error"] = str(error)
                if "title" not in entry and isinstance(raw, dict):
                    entry["title"] = raw.get("title", raw.get("标题", ""))
            preview.append(entry)
    return preview


def idea_order(item):
    if item["status"] == "archived":
        return 5
    if item.get("material_status") == "waiting":
        return 4
    if item.get("material_status") == "ready":
        return 0 if item.get("priority") else 2
    if item.get("priority"):
        return 1
    return 3


def priority_reply(items):
    active = [item for item in items if item["kind"] == "idea" and item["status"] != "archived"]
    ready = [item for item in active if item.get("material_status") == "ready"]
    marked = [item for item in active if item.get("priority") and item.get("material_status") != "waiting"]
    marked = [item for item in marked if item not in ready]
    waiting = [item for item in active if item.get("material_status") == "waiting"]
    candidates = [item for item in active if item.get("material_status") not in ("ready", "waiting")
                  and not item.get("priority") and item.get("materials")]
    candidates.sort(key=lambda item: (bool(item.get("verification")), -len(item["materials"])))
    ready.sort(key=idea_order)
    lines = [f"选题库目前有 {len(ready)} 条可写，另有 {len(marked)} 条优先写的选题待确认素材。"]
    if ready:
        lines.append("可以先写")
        lines.extend(f"• {item['title']} · {len(item.get('materials', []))} 项素材" for item in ready[:4])
    if marked:
        lines.append("有星标，先核对素材")
        lines.extend(f"• {item['title']}" for item in marked[:4])
    if candidates:
        lines.append("接下来可核对这些选题")
        lines.extend(f"• {item['title']} · 已有 {len(item['materials'])} 项素材" for item in candidates[:3])
    if waiting:
        lines.append("等补素材")
        lines.extend(f"• {item['title']}" + (f" · {item['verification'][:110]}" if item.get("verification") else "") for item in waiting[:4])
    return "\n".join(lines)
