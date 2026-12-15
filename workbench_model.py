import ipaddress
import json
import os
from dataclasses import dataclass, field
from http.client import HTTPException
from pathlib import Path
from threading import Lock
from time import monotonic
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener

from workbench_store import PROJECT_DIR, WorkbenchError, replace_file, string


LOCAL_ENDPOINTS = (
    ("Ollama", "http://127.0.0.1:11434/v1"),
    ("LM Studio", "http://127.0.0.1:1234/v1"),
)
MODEL_PRESETS = {
    "bailian": {"label": "阿里云百炼", "base_url": "https://dashscope.aliyuncs.com/compatible-mode/v1", "model": "qwen-plus",
                "hint": "填写中国大陆百炼 API Key。业务空间或地域有专属地址时，可替换接口地址。"},
    "tokenhub": {"label": "腾讯云 TokenHub", "base_url": "https://tokenhub.tencentmaas.com/v1", "model": "hy4",
                 "hint": "填写腾讯云 TokenHub 在线推理 API Key。默认模型为腾讯混元 Hy4。"},
    "hunyuan": {"label": "腾讯混元旧接口", "base_url": "https://api.hunyuan.cloud.tencent.com/v1", "model": "hunyuan-turbos-latest",
                "hint": "用于已开通混元旧接口的 API Key。新开通可选择腾讯云 TokenHub。"},
    "ark": {"label": "火山引擎方舟", "base_url": "https://ark.cn-beijing.volces.com/api/v3", "model": "doubao-seed-2-1-lite-260915",
            "hint": "填写火山方舟 API Key，可用已开通的模型 ID 或推理接入点 ID 替换默认模型。"},
    "ollama": {"label": "本机 Ollama", "base_url": LOCAL_ENDPOINTS[0][1], "model": "", "hint": "先在本机服务加载一个对话模型。"},
    "lmstudio": {"label": "本机 LM Studio", "base_url": LOCAL_ENDPOINTS[1][1], "model": "", "hint": "先在本机服务加载一个对话模型。"},
}
ENV_KEYS = {f"{prefix}_{name}" for prefix in ("WORKBENCH_AI", "OPENAI") for name in ("BASE_URL", "MODEL", "API_KEY")}
ENV_KEYS.add("WORKBENCH_AI_CONFIG")
MAX_RESPONSE = 512_000


class ModelError(Exception):
    pass


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, request, file, code, message, headers, new_url):
        return None


def is_loopback(host):
    if host == "localhost":
        return True
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


@dataclass(frozen=True)
class Model:
    label: str
    base_url: str
    model: str = ""
    api_key: str = field(default="", repr=False)

    def __post_init__(self):
        try:
            url = urlsplit(self.base_url.strip())
            if not url.hostname or url.scheme not in ("http", "https") or url.username or url.password or url.query or url.fragment:
                raise ValueError()
            if url.scheme == "http" and self.api_key and not is_loopback(url.hostname):
                raise ModelError("带密钥的模型地址请使用 HTTPS 或本机回环地址。")
        except ValueError as error:
            raise ModelError("模型地址需要是 OpenAI 兼容服务的 http 或 https 基址。") from error
        normalized = url._replace(path=url.path.rstrip("/") or "/v1").geturl()
        object.__setattr__(self, "base_url", normalized)

    @property
    def local(self):
        return is_loopback(urlsplit(self.base_url).hostname)

    @property
    def preset(self):
        return next((key for key, item in MODEL_PRESETS.items() if item["base_url"] == self.base_url), None)

    def request(self, resource, data=None, timeout=30):
        headers = {"Accept": "application/json"}
        body = None
        if data is not None:
            headers["Content-Type"] = "application/json"
            body = json.dumps(data, ensure_ascii=False).encode("utf-8")
        if self.api_key:
            headers["Authorization"] = f"Bearer {self.api_key}"
        try:
            client = build_opener(ProxyHandler({}), NoRedirect()) if self.local else build_opener(NoRedirect())
            with client.open(Request(f"{self.base_url}/{resource}", data=body, headers=headers), timeout=timeout) as response:
                content = response.read(MAX_RESPONSE + 1)
            if len(content) > MAX_RESPONSE:
                raise ModelError("模型返回内容超过大小限制。")
            return json.loads(content)
        except HTTPError as error:
            if error.code == 413:
                raise ModelError("模型接口拒收了这次输入，请分段发送。") from error
            raise ModelError(f"模型接口返回 HTTP {error.code}。") from error
        except (TimeoutError, URLError) as error:
            if isinstance(getattr(error, "reason", error), TimeoutError):
                raise ModelError("模型响应超时，请稍后重试。长内容可以分段发送。") from error
            raise ModelError("暂时无法连接模型接口，请检查网络和模型地址。") from error
        except (ValueError, OSError, HTTPException) as error:
            raise ModelError("暂时无法读取模型接口。") from error

    def available_model(self):
        if self.model:
            return self
        if not self.local:
            raise ModelError("请在模型配置里填写模型名称。")
        result = self.request("models", timeout=0.6)
        records = result.get("data", []) if isinstance(result, dict) else []
        for record in records if isinstance(records, list) else []:
            name = record.get("id") if isinstance(record, dict) else None
            if isinstance(name, str) and name and "embed" not in name.casefold():
                return Model(self.label, self.base_url, name, self.api_key)
        raise ModelError("本机服务已启动，请先加载一个对话模型。")

    def completion_message(self, body, timeout):
        if (self.preset == "ark" and self.model.startswith("doubao-seed-2-")) or (self.preset == "tokenhub" and self.model in ("hy4", "hy4-flash")):
            body["thinking"] = {"type": "disabled"}
        if self.preset == "bailian" and self.model.startswith("qwen4-max"):
            body["enable_thinking"] = False
        result = self.request("chat/completions", body, timeout=timeout)
        try:
            choice = result["choices"][0]
            message = choice["message"]
        except (IndexError, KeyError, TypeError) as error:
            raise ModelError("模型接口未返回可读取的回答。") from error
        if choice.get("finish_reason") == "length":
            raise ModelError("模型回答超出生成长度，请缩小问题范围或分段处理。")
        if choice.get("finish_reason") == "content_filter":
            raise ModelError("模型服务未返回可显示的回答，请调整输入后重试。")
        if not isinstance(message, dict):
            raise ModelError("模型接口未返回可读取的回答。")
        return message

    def chat(self, instructions, prompt, *, max_tokens=800, timeout=30):
        body = {
            "model": self.model,
            "messages": [{"role": "system", "content": instructions}, {"role": "user", "content": prompt}],
            "max_tokens": max_tokens,
        }
        content = self.completion_message(body, timeout).get("content")
        if not isinstance(content, str) or not content.strip():
            raise ModelError("模型接口未返回可读取的回答。")
        return content

    def chat_tools(self, instructions, prompt, tools, *, max_tokens=600, timeout=30):
        """走 function calling：模型要么返回一个工具调用，要么返回普通文字。

        返回 dict：{"tool": 工具名, "args": 参数对象} 或 {"reply": 文字回复}。
        """
        body = {
            "model": self.model,
            "messages": [{"role": "system", "content": instructions},
                         {"role": "user", "content": prompt}],
            "tools": tools,
            "max_tokens": max_tokens,
        }
        message = self.completion_message(body, timeout)
        tool_calls = message.get("tool_calls")
        if tool_calls:
            try:
                function = tool_calls[0]["function"]
                name = function["name"]
                arguments = function.get("arguments")
                if not isinstance(name, str):
                    raise TypeError()
                args = json.loads("{}" if arguments in (None, "") else arguments)
            except (IndexError, KeyError, ValueError, TypeError) as error:
                raise ModelError("模型返回的工具调用无法读取。") from error
            if not isinstance(args, dict):
                raise ModelError("模型返回的工具参数不是对象。")
            return {"tool": name, "args": args}
        content = message.get("content")
        if not isinstance(content, str) or not content.strip():
            raise ModelError("模型接口未返回可读取的回答，请重试或分段发送。")
        return {"reply": content}


def project_environment(path):
    values = {}
    if path.is_file():
        try:
            with path.open(encoding="utf-8-sig") as source:
                for line in source.read(64_000).splitlines():
                    key, separator, raw = line.strip().removeprefix("export ").partition("=")
                    if separator and key.strip() in ENV_KEYS:
                        value = raw.strip()
                        if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
                            value = value[1:-1]
                        values[key.strip()] = value
        except (OSError, UnicodeError) as error:
            raise ModelError("无法读取项目的 .env 模型配置。") from error
    values.update({key: os.environ[key] for key in ENV_KEYS if key in os.environ})
    return values


def read_model_file(path, label):
    try:
        with path.open(encoding="utf-8-sig") as source:
            data = json.loads(source.read(64_000))
        base = data["base_url"]
        name = data.get("model", "")
        key = data.get("api_key", "")
        if not all(isinstance(value, str) for value in (base, name, key)):
            raise TypeError()
        return Model(label, base, name, key)
    except (KeyError, AttributeError, TypeError, OSError, ValueError) as error:
        raise ModelError("模型配置需要包含 base_url，并可填写 model 和 api_key。") from error


class ModelConfig:
    def __init__(self, project_dir=PROJECT_DIR, data_dir=None):
        self.project_dir = project_dir
        self.settings_path = Path(data_dir or self.project_dir / "data") / "assistant-model.json"
        self.settings_lock = Lock()
        self.discovery_lock = Lock()
        self.discovery_result = None
        self.discovery_expires = 0

    def configured_model(self):
        if self.settings_path.is_file():
            return read_model_file(self.settings_path, "工作台设置")
        env = project_environment(self.project_dir / ".env")
        explicit = env.get("WORKBENCH_AI_BASE_URL")
        if explicit:
            return Model("工作台环境变量", explicit, env.get("WORKBENCH_AI_MODEL", ""), env.get("WORKBENCH_AI_API_KEY", ""))
        if env.get("OPENAI_MODEL") and (env.get("OPENAI_BASE_URL") or env.get("OPENAI_API_KEY")):
            return Model("兼容环境变量", env.get("OPENAI_BASE_URL") or "https://api.openai.com/v1",
                         env["OPENAI_MODEL"], env.get("OPENAI_API_KEY", ""))
        configured_path = env.get("WORKBENCH_AI_CONFIG")
        path = Path(configured_path).expanduser() if configured_path else Path.home() / ".config" / "personal-workbench" / "model.json"
        if not path.is_absolute():
            path = self.project_dir / path
        if path.is_file():
            return read_model_file(path, "本机模型配置")
        if configured_path:
            raise ModelError("找不到指定的本机模型配置文件。")
        if env.get("WORKBENCH_AI_API_KEY"):
            raise ModelError("请在同一模型配置里填写 WORKBENCH_AI_BASE_URL。")
        return None

    def get(self):
        model = self.configured_model()
        if model:
            return model.available_model()
        with self.discovery_lock:
            if monotonic() < self.discovery_expires:
                return self.discovery_result
            self.discovery_result = None
            for label, endpoint in LOCAL_ENDPOINTS:
                try:
                    self.discovery_result = Model(label, endpoint).available_model()
                    break
                except ModelError:
                    continue
            self.discovery_expires = monotonic() + 6
            return self.discovery_result

    def status(self):
        try:
            model = self.get()
            if model:
                label = MODEL_PRESETS.get(model.preset, {}).get("label", model.label)
                return {"configured": True, "label": label, "model": model.model, "local": model.local}
            return {"configured": False, "label": "快速指令", "detail": "还没发现模型。可以先记待办和改进度。"}
        except ModelError as error:
            return {"configured": False, "label": "快速指令", "detail": str(error)}

    def settings(self):
        try:
            model = self.configured_model() or self.get()
        except ModelError:
            model = None
        return {"saved": self.settings_path.is_file(), "base_url": model.base_url if model else "",
                "model": model.model if model else "", "has_key": bool(model and model.api_key),
                "source": model.label if model else "", "preset": model.preset if model else None,
                "presets": MODEL_PRESETS, "status": self.status()}

    def candidate(self, data):
        base_url = string(data.get("base_url", ""), "接口地址", 1500, required=True)
        model_name = string(data.get("model", ""), "模型名称", 260)
        key = string(data.get("api_key", ""), "API Key", 4000)
        if "\n" in key or "\r" in key:
            raise WorkbenchError("请粘贴一行 API Key。")
        clean = Model("工作台设置", base_url, model_name)
        if not key and not data.get("clear_key"):
            try:
                previous = self.configured_model()
            except ModelError:
                previous = None
            if previous and previous.base_url == clean.base_url:
                key = previous.api_key
        model = Model("工作台设置", clean.base_url, clean.model, key)
        if not model.local and model.preset and not model.api_key:
            raise ModelError("请填写与所选服务对应的 API Key。")
        if not model.local and not model.model:
            raise ModelError("请填写服务商提供的模型名称。")
        return model

    def save_settings(self, data):
        with self.settings_lock:
            model = self.candidate(data)
            blob = json.dumps({"base_url": model.base_url, "model": model.model, "api_key": model.api_key}, ensure_ascii=False)
            replace_file(self.settings_path, blob.encode("utf-8"), create=not self.settings_path.exists())
            self.settings_path.chmod(0o600)
        return self.settings()

    def reset_settings(self):
        with self.settings_lock:
            self.settings_path.unlink(missing_ok=True)
        return self.settings()

    def test_settings(self, data):
        model = self.candidate(data).available_model()
        model.chat("Respond with one word.", "OK", max_tokens=96, timeout=18)
        return {"model": model.model, "local": model.local}
