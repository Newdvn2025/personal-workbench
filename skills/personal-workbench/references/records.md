# 本机接入与记录格式

这台 Mac 上的工作台入口是 `<你的工作台目录>/workbench.py`。支持本机终端的 AI 可直接调用。网页是否打开都能写入同一台账。

```sh
python3 '<你的工作台目录>/workbench.py' list --query '项目标题或关键词'
python3 '<你的工作台目录>/workbench.py' save --file '/本次任务/记录.json'
python3 '<你的工作台目录>/workbench.py' show '返回的记录ID' --markdown
```

在获准写入的临时或任务目录生成 UTF-8 JSON。也可把 JSON 通过标准输入交给 `save`。正文较长时，用 `save --file 记录.json --markdown-file 草稿.md`，脚本会把草稿写到 Markdown 内容库。已有内容库内的稿件可传 `article_path` 直接关联，使用相对内容库路径或绝对路径。

## 字段

| 字段 | 用法 |
| --- | --- |
| `kind` | `task` 任务、`project` 项目、`share` 待分享文章、`idea` 选题 |
| `title` | 新记录标题，更新可省略 |
| `id` | `list` 或 `show` 返回的记录 ID，继续同一件事时使用 |
| `summary` | 项目进展、文章摘要或选题准备讲什么 |
| `experience` | 选题的复盘素材。保留问题、AI 的实际做法和踩坑、核对过的结果、别人可复用的步骤或条件 |
| `progress`、`verification` | 选题做到哪一步、写之前还要补什么 |
| `column` | 知识库栏目，未定时可省略或填 `null` |
| `priority` | `true` 加优先写星标 |
| `material_status` | `ready` 可写、`waiting` 等补素材、`unreviewed` 未核对 |
| `materials` | 多个 `{ "name": "成片", "reference": "本机路径或网页链接" }` |
| `source` | 可访问的项目路径、真实对话链接或成果引用。任务跨对话接续时优先保留原对话链接 |
| `agent` | 实际执行的 AI 或客户端名称，确定时填写 |
| `status` | 任务 `todo` 待办、`doing` 进行中、`done` 已完成；项目 `active` 进行中、`paused` 暂停、`done` 已完成；分享 `draft` 待分享、`revision` 待调整、`published` 已发布；选题 `new` 待筛选、`selected` 已选用、`archived` 已归档 |
| `lane` | 任务归类，`main` 主线、`side` 支线、`later` 稍后做、`spark` 工作灵感 |
| `quadrant` | 任务四象限，`urgent_important` 重要且紧急、`important` 重要不紧急、`urgent` 紧急不重要、`neither` 不紧急不重要；未归类可填 `null` |
| `start_date`、`end_date` | 任务的计划日期，使用 `YYYY-MM-DD`；单日排期可填同一天，未定日期可省略，两项设为 `null` 可取消排期 |
| `next_step` | 任务或项目的下一步 |
| `markdown` | 待分享的完整 Markdown 字符串，也可传临时正文文件 |
| `markdown_hash` | 已有正文修订时填写 `show ID --markdown` 返回的 `markdown_hash` |
| `article_path` | 新建分享记录时关联已存在的 Markdown 文件，与 `markdown` 二选一 |
| `project_id` | 任务、选题或待分享记录关联的已有项目 ID |
| `idea_id` | 任务或稿件的已有选题 ID。从选题写稿时，台账会将待筛选选题标为已选用 |
| `knowledge_published` | `true` 表示已发布到知识库 |
| `knowledge_path` | 稿件沉淀进 vault 后的相对路径（如 `wiki/标题.md`），发布后由台账回写 |
| `revision` | 可选的记录版本。携带 `show` 返回值可防止更新期间覆盖别处改动 |

新任务默认是支线待办；新项目、稿件和选题默认是进行中、待分享和待筛选。更新时只传本轮要改的字段。未传 ID 时按记录类型和规范化标题查找；同名但不同项目可在初次保存时提供稳定的 `key`，后续优先用 ID。遇到版本冲突，读回当前记录再按本轮要求合并。直接使用返回的 `url` 和 `path`。

## 任务示例

```json
{
  "kind": "task",
  "title": "整理字幕交稿清单",
  "lane": "later",
  "next_step": "用本轮试片核对字幕与时间码"
}
```

对话里说「一会要做」时，用当天在上海的日期填 `start_date` 和 `end_date`，从甘特图可直接看到；用户只说「晚些时候」可先留在稍后做。用 `list --kind task` 查找工作任务。

从选题写稿前，先 `show 选题ID`。如需查找这条选题的已有稿件，可用 `list --kind share` 检查 `idea_id`。有来源项目的选题可以先读回项目的 `source` 和相关成果。写入关联文章时，台账可根据选题补上来源项目。

## 可导入的选题记录

```json
{
  "kind": "idea",
  "title": "用三个真实项目比较 AI 如何接续任务",
  "summary": "选一件暂停、一件完稿和一个临时灵感，记录第二次打开时需要多少上下文。"
}
```

## 成批录入

每一项使用上面的选题字段，标题是唯一必填项。栏目使用「AI 零基础启动线」「AI 自媒体线」「AI 做产品线」「AI 编程实战」「职场提效」「AIGC 视觉」「借助 AI 做项目变现」。已选好的优先写和等补素材在各条记录里写入。

```sh
python3 '<你的工作台目录>/workbench.py' import-ideas --file '/本次任务/选题.json'
python3 '<你的工作台目录>/workbench.py' import-ideas --file '/本次任务/选题.json' --apply
```

同一个命令接收 JSON 列表、Markdown 表格或逐行清单。第一条命令返回预览，`--apply` 一次保存有效且没有重复提示的候选。想逐项确认相似选题时，将同一份清单粘到工作台「选题库 → 批量录入」中。录入后可在页面批量改栏目、星标和素材状态。

项目做完后的选题仍使用 `kind: "idea"`，另外保存 `experience`；需要写文章时，用 `kind: "share"`、`title`、`idea_id` 和 `markdown` 写入稿件。已有文章续写时，用 `id` 和 `show --markdown` 返回的 `markdown_hash` 写回同一份正文。

如果只有聊天或文件输出能力，可按同一字段生成可下载的 `.json`。选题可走「批量录入」，文章通过 `markdown` 字段带上全文，在「同步 Skill → 导入 JSON」选择文件。先前的本地项目和记录可在有访问权限的会话中查找。

## 知识库发布

工作台会把「发布到知识库」的稿件复制进本机 Obsidian vault 的 `wiki/`。发布是可回滚动作：只新建或覆盖 vault 里的 `.md`，不删除任何文件。

```sh
# 列出知识库已沉淀的笔记（只读）
python3 '<你的工作台目录>/workbench.py' knowledge-notes
```

发布通过工作台网页操作（待分享计划 → 打开稿件 → 「发布到知识库」），或在本机服务运行时调用 `/api/knowledge/publish`。发布后台账会把 `knowledge_published` 标为 `true`，并回写 `knowledge_path` 记录沉淀路径。目标 vault 默认是 `~/Obsidian-AI知识库示例`，可在工作台「设置 → 知识库」里改，或设置环境变量 `WORKBENCH_VAULT`。vault 需包含 `CLAUDE.md` 才视为已配置。
