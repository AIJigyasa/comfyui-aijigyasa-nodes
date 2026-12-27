"""API Key Vault: keys live in a file outside ComfyUI, never in the workflow.

A workflow only ever stores the key's NAME ("openai"). The value is read from
the vault file when the node runs and goes straight into the next node over a
link, so saved workflows, PNG metadata and /history carry no secret. The
browser is never sent a value either: the list route returns names and a mask.

On Windows the file is encrypted with DPAPI (bound to this Windows user), so a
copy of the folder on another machine or account cannot be read.
"""
import base64
import ctypes
import hashlib
import json
import os
import sys
import time
import urllib.error
import urllib.request

import folder_paths

DEFAULT_DIR = os.path.join(os.path.expanduser("~"), ".aijigyasa_keys")
KEYS_FILE = "api_keys.json"
NO_KEYS = "(no keys saved)"
DEFAULT_MODEL = "(provider default)"  # sends "", which the H3 nodes read as "use the provider's default"
PROVIDERS = ["openai", "anthropic", "gemini", "openrouter", "other"]


# ---------- where the vault lives ----------
def _pointer_path():
    # the chosen folder is remembered in ComfyUI's user dir; only a path, no secret
    return os.path.join(folder_paths.get_user_directory(), "aijigyasa_keys_location.txt")


def vault_dir():
    env = os.environ.get("AIJIGYASA_KEYS_DIR", "").strip()
    if env:
        return env
    try:
        with open(_pointer_path(), encoding="utf-8") as f:
            d = f.read().strip()
            if d:
                return d
    except OSError:
        pass
    return DEFAULT_DIR


def _vault_file():
    return os.path.join(vault_dir(), KEYS_FILE)


# ---------- encryption (Windows DPAPI, else plain) ----------
class _Blob(ctypes.Structure):
    _fields_ = [("cbData", ctypes.c_uint32), ("pbData", ctypes.POINTER(ctypes.c_char))]


def _dpapi(data, protect):
    crypt32 = ctypes.windll.crypt32
    kernel32 = ctypes.windll.kernel32
    buf = ctypes.create_string_buffer(data, len(data))
    src = _Blob(len(data), ctypes.cast(buf, ctypes.POINTER(ctypes.c_char)))
    out = _Blob()
    fn = crypt32.CryptProtectData if protect else crypt32.CryptUnprotectData
    # CRYPTPROTECT_UI_FORBIDDEN = 1: never pop a dialog from a server thread
    if not fn(ctypes.byref(src), None, None, None, None, 1, ctypes.byref(out)):
        raise OSError(f"DPAPI {'encrypt' if protect else 'decrypt'} failed "
                      f"(error {ctypes.GetLastError()}); was the file made by another Windows user?")
    try:
        return ctypes.string_at(out.pbData, out.cbData)
    finally:
        kernel32.LocalFree(out.pbData)


def _seal(value):
    raw = value.encode("utf-8")
    if sys.platform == "win32":
        return {"enc": "dpapi", "data": base64.b64encode(_dpapi(raw, True)).decode()}
    return {"enc": "plain", "data": base64.b64encode(raw).decode()}


def _open(entry):
    raw = base64.b64decode(entry["data"])
    if entry.get("enc") == "dpapi":
        raw = _dpapi(raw, False)
    return raw.decode("utf-8")


# ---------- file ----------
def load():
    try:
        with open(_vault_file(), encoding="utf-8") as f:
            data = json.load(f)
        return data if isinstance(data.get("keys"), dict) else {"keys": {}}
    except FileNotFoundError:
        return {"keys": {}}
    except (OSError, ValueError) as e:
        raise RuntimeError(f"API Key Vault file {_vault_file()} is unreadable ({e}). "
                           "Fix or delete it; nothing was changed.")


def save(data, folder=None):
    d = folder or vault_dir()
    os.makedirs(d, exist_ok=True)
    path = os.path.join(d, KEYS_FILE)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=1)
    # os.replace fails with WinError 5 while another process has the file open
    for _ in range(10):
        try:
            os.replace(tmp, path)
            return
        except PermissionError:
            time.sleep(0.1)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=1)
    os.remove(tmp)


def clean_name(name):
    return " ".join(str(name).split())[:60]


def get_value(name):
    entry = load()["keys"].get(name)
    return None if entry is None else _open(entry)


def guess_provider(name, env=""):
    t = f"{name} {env}".lower()
    for needle, prov in (("openrouter", "openrouter"), ("open router", "openrouter"), ("anthropic", "anthropic"),
                         ("claude", "anthropic"), ("gemini", "gemini"), ("google", "gemini"),
                         ("openai", "openai"), ("gpt", "openai")):
        if needle in t:
            return prov
    return "other"


def _clean_models(text):
    return [m for m in dict.fromkeys(x.strip() for x in str(text).replace("\n", ",").split(",")) if m]


def set_key(name, value=None, env_var=None, provider=None, models=None):
    """Add or update. value=None keeps the stored value (edit only the other fields)."""
    name = clean_name(name)
    if not name or name == NO_KEYS:
        raise ValueError("a key needs a name")
    data = load()
    entry = data["keys"].get(name, {})
    if value is not None:
        value = value.strip()
        if not value:
            raise ValueError("the key value is empty")
        entry.update(_seal(value))
        entry["hint"] = value[-4:] if len(value) >= 12 else ""
    elif "data" not in entry:
        raise ValueError(f"'{name}' is new, so it needs a value")
    if env_var is not None:
        entry["env"] = "".join(ch for ch in env_var.upper() if ch.isalnum() or ch == "_")
    if provider is not None:
        entry["provider"] = provider if provider in PROVIDERS else "other"
    entry.setdefault("provider", guess_provider(name, entry.get("env", "")))
    if models is not None:
        # typed by hand: the only list an "other" provider can have
        entry["models"] = _clean_models(models)
        entry["models_source"] = "typed"
    entry["updated"] = time.strftime("%Y-%m-%d %H:%M")
    data["keys"][name] = entry
    save(data)
    export_env()


def delete_key(name):
    data = load()
    entry = data["keys"].pop(name, None)
    if entry and entry.get("env") and os.environ.get(entry["env"]) == _open(entry):
        del os.environ[entry["env"]]
    save(data)


def listing():
    """What the browser may see: names, env var names, a mask. Never a value."""
    rows = []
    for name, e in sorted(load()["keys"].items(), key=lambda kv: kv[0].lower()):
        rows.append({"name": name, "env": e.get("env", ""), "hint": e.get("hint", ""),
                     "updated": e.get("updated", ""), "encrypted": e.get("enc") == "dpapi",
                     "provider": e.get("provider") or guess_provider(name, e.get("env", "")),
                     "models": e.get("models", []), "models_updated": e.get("models_updated", ""),
                     "models_source": e.get("models_source", "")})
    return {"keys": rows, "folder": vault_dir(), "file": _vault_file()}


def _http_json(req, timeout=20):
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.loads(r.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        body = e.read().decode("utf-8", "ignore")[:300]
        hint = " The key was rejected: check it is right and still active." if e.code in (401, 403) else ""
        raise RuntimeError(f"HTTP {e.code} from {req.full_url.split('?')[0]}.{hint} {body}".strip())
    except urllib.error.URLError as e:
        raise RuntimeError(f"could not reach {req.full_url.split('?')[0]}: {e.reason}")


def fetch_models(provider, key):
    """Model ids exactly as the provider's own API wants them in a request."""
    if provider == "openai":
        data = _http_json(urllib.request.Request("https://api.openai.com/v1/models",
                                                 headers={"Authorization": f"Bearer {key}"}))
        return sorted(m["id"] for m in data.get("data", []))
    if provider == "anthropic":
        data = _http_json(urllib.request.Request(
            "https://api.anthropic.com/v1/models?limit=1000",
            headers={"x-api-key": key, "anthropic-version": "2023-06-01"}))
        return [m["id"] for m in data.get("data", [])]  # newest first, as the API returns them
    if provider == "gemini":
        models, token = [], ""
        for _ in range(10):
            url = "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000" + (
                f"&pageToken={token}" if token else "")
            # key in a header, not the URL, so it never lands in a proxy or error log
            data = _http_json(urllib.request.Request(url, headers={"x-goog-api-key": key}))
            for m in data.get("models", []):
                if "generateContent" in m.get("supportedGenerationMethods", []):
                    # the API names them "models/gemini-x"; H3 builds ".../models/{model}:generateContent",
                    # so the prefix must go or the URL doubles it
                    models.append(m["name"].split("/", 1)[-1])
            token = data.get("nextPageToken", "")
            if not token:
                break
        return sorted(set(models))
    if provider == "openrouter":
        data = _http_json(urllib.request.Request("https://openrouter.ai/api/v1/models",
                                                 headers={"Authorization": f"Bearer {key}"}))
        return sorted(m["id"] for m in data.get("data", []))
    raise RuntimeError("this key's provider is 'other', so there is no list to fetch: type the model names instead.")


def refresh_models(name):
    data = load()
    entry = data["keys"].get(name)
    if entry is None:
        raise ValueError(f"no key named '{name}'")
    prov = entry.get("provider") or guess_provider(name, entry.get("env", ""))
    models = fetch_models(prov, _open(entry))
    if not models:
        raise RuntimeError(f"{prov} answered but listed no usable models for this key; the list was left as it was.")
    entry.update(provider=prov, models=models, models_source="fetched",
                 models_updated=time.strftime("%Y-%m-%d %H:%M"))
    save(data)
    return len(models)


def export_env():
    """Put keys that name an environment variable into os.environ, for nodes that read env vars."""
    done, problems = [], []
    try:
        keys = load()["keys"]
    except RuntimeError as e:
        return [], [str(e)]
    for name, e in keys.items():
        if e.get("env"):
            try:
                os.environ[e["env"]] = _open(e)
                done.append(e["env"])
            except Exception as ex:  # noqa: BLE001
                problems.append(f"{name}: {ex}")
    return done, problems


def _gets_shared(folder):
    """True for a folder whose files travel with a node pack when it is zipped or uploaded."""
    # realpath, so a shortcut or junction that leads into a pack is caught too
    real = os.path.normcase(os.path.realpath(folder))
    pack = os.path.normcase(os.path.realpath(os.path.dirname(os.path.dirname(__file__))))
    return real == pack or real.startswith(pack + os.sep) or "custom_nodes" in real.lower().split(os.sep)


def move_vault(new_dir):
    """Copy the vault to new_dir, point at it, and remove the old file."""
    new_dir = os.path.abspath(os.path.expanduser(new_dir.strip()))
    if os.environ.get("AIJIGYASA_KEYS_DIR", "").strip():
        # the env var wins over the saved choice, so a move would copy the keys, delete
        # the old file, and then keep reading the old folder: every key would vanish
        raise ValueError("The vault folder is fixed by the AIJIGYASA_KEYS_DIR environment variable. "
                         "Change that variable instead, then restart ComfyUI.")
    if _gets_shared(new_dir):
        raise ValueError("That folder is inside a node pack or custom_nodes, so your keys file would go along "
                         "when you upload or share it. Pick a folder outside ComfyUI's custom_nodes.")
    old_file = _vault_file()
    data = load()
    if os.path.abspath(os.path.dirname(old_file)) == new_dir:
        return
    if os.path.exists(os.path.join(new_dir, KEYS_FILE)):
        raise ValueError(f"{new_dir} already has a {KEYS_FILE}; move or delete it first so no keys are overwritten.")
    save(data, new_dir)
    with open(_pointer_path(), "w", encoding="utf-8") as f:
        f.write(new_dir)
    if os.path.exists(old_file):
        os.remove(old_file)


# ---------- routes ----------
try:
    from server import PromptServer
    from aiohttp import web

    _routes = PromptServer.instance.routes

    def _ok():
        return web.json_response(listing())

    def _err(e):
        return web.json_response({"error": str(e)}, status=400)

    @_routes.get("/aijigyasa/keys/list")
    async def _keys_list(request):
        try:
            return _ok()
        except Exception as e:  # noqa: BLE001
            return _err(e)

    @_routes.post("/aijigyasa/keys/set")
    async def _keys_set(request):
        b = await request.json()
        try:
            set_key(b.get("name", ""), b.get("value"), b.get("env"), b.get("provider"), b.get("models"))
            return _ok()
        except Exception as e:  # noqa: BLE001
            return _err(e)

    @_routes.post("/aijigyasa/keys/models")
    async def _keys_models(request):
        b = await request.json()
        import asyncio
        try:
            # a slow provider must not stall ComfyUI's web server
            n = await asyncio.get_running_loop().run_in_executor(None, refresh_models, b.get("name", ""))
            out = listing()
            out["fetched"] = n
            return web.json_response(out)
        except Exception as e:  # noqa: BLE001
            return _err(e)

    @_routes.post("/aijigyasa/keys/delete")
    async def _keys_delete(request):
        b = await request.json()
        try:
            delete_key(b.get("name", ""))
            return _ok()
        except Exception as e:  # noqa: BLE001
            return _err(e)

    @_routes.post("/aijigyasa/keys/move")
    async def _keys_move(request):
        b = await request.json()
        try:
            move_vault(b.get("folder", ""))
            return _ok()
        except Exception as e:  # noqa: BLE001
            return _err(e)
except Exception as _ex:
    print(f"[AijigyasaApiKey] routes not registered: {_ex}")

_exported, _problems = export_env()
if _exported:
    print(f"[AijigyasaApiKey] set environment variables from the vault: {', '.join(_exported)}")
for _p in _problems:
    print(f"[AijigyasaApiKey] could not export a key: {_p}")


class AijigyasaApiKey:
    """Output a stored API key by name; the workflow saves only the name."""

    @classmethod
    def INPUT_TYPES(cls):
        try:
            rows = listing()["keys"]
            names = [r["name"] for r in rows]
            models = sorted({m for r in rows for m in r["models"]})
        except Exception:  # noqa: BLE001
            names, models = [], []
        return {"required": {
            "key": (names or [NO_KEYS], {
                "tooltip": "Which saved key to send. Only this name is saved in the workflow.",
            }),
            "model": ([DEFAULT_MODEL] + models, {
                "tooltip": "Model for this key's provider. Wire 'model' into a node's api_model. "
                           "(provider default) sends nothing, so that node uses its own default.",
            }),
        }}

    # model is appended after api_key: outputs bind by index, so existing links keep slot 0
    RETURN_TYPES = ("STRING", "STRING")
    RETURN_NAMES = ("api_key", "model")
    FUNCTION = "get"
    CATEGORY = "🟡 AI Jigyasa/🔑 Keys"

    @classmethod
    def IS_CHANGED(cls, key, model=DEFAULT_MODEL):
        # re-run when the stored value changes, without the value itself leaving this process
        try:
            v = get_value(key) or ""
        except Exception:  # noqa: BLE001
            return float("nan")
        return hashlib.sha256(v.encode()).hexdigest() + model

    @classmethod
    def VALIDATE_INPUTS(cls, key, model=DEFAULT_MODEL):
        # our own message instead of ComfyUI's "value not in list" for shared workflows
        return True

    def get(self, key, model=DEFAULT_MODEL):
        if key == NO_KEYS:
            raise RuntimeError("API Key Vault is empty. Click '+ add key' on the node to save one.")
        value = get_value(key)
        if value is None:
            raise RuntimeError(
                f"No key named '{key}' in the vault at {_vault_file()}. This workflow was probably "
                "shared from another machine: add a key with that name, or pick one of yours.")
        return (value, "" if model in (DEFAULT_MODEL, "", None) else model)


NODE_CLASS_MAPPINGS = {"AijigyasaApiKey": AijigyasaApiKey}
NODE_DISPLAY_NAME_MAPPINGS = {"AijigyasaApiKey": "API Key Vault"}
