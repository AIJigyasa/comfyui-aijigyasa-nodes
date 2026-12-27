import json
import os
import re
import subprocess
import time
import uuid
import wave

import numpy as np
import torch

import folder_paths

from .video_compare import _get_ffmpeg, _pipe_frames_to_ffmpeg

try:
    from comfy_execution.graph import ExecutionBlocker
except Exception:
    ExecutionBlocker = None

VAULT_SUBFOLDER = "aijigyasa_vault"
# per-clip outputs come after images/audio/fps: outputs bind by index, so these
# are appended and the frontend only ever hides unconnected ones from the end
MAX_CLIP_OUTPUTS = 16
FIXED_OUTPUTS = 3


def _vault_root():
    root = os.path.join(folder_paths.get_output_directory(), VAULT_SUBFOLDER)
    os.makedirs(root, exist_ok=True)
    return root


def _safe_name(name):
    name = re.sub(r"[^A-Za-z0-9_\- ]", "", str(name)).strip() or "default"
    return name


def _vault_dir(name):
    d = os.path.join(_vault_root(), _safe_name(name))
    os.makedirs(d, exist_ok=True)
    return d


def _manifest_path(name):
    return os.path.join(_vault_dir(name), "manifest.json")


def _load_manifest(name):
    try:
        with open(_manifest_path(name), "r", encoding="utf-8") as f:
            data = json.load(f)
        if isinstance(data.get("clips"), list):
            return data
    except Exception:
        pass
    return {"clips": []}


def _save_manifest(name, manifest):
    with open(_manifest_path(name), "w", encoding="utf-8") as f:
        json.dump(manifest, f, indent=1)


def _save_wav(audio, path):
    waveform = audio["waveform"]
    if waveform.ndim == 3:
        waveform = waveform[0]
    data = waveform.cpu().float().numpy()
    pcm = (np.clip(data, -1.0, 1.0) * 32767.0).astype("<i2")
    with wave.open(path, "wb") as wf:
        wf.setnchannels(pcm.shape[0])
        wf.setsampwidth(2)
        wf.setframerate(int(audio["sample_rate"]))
        wf.writeframes(pcm.T.reshape(-1).tobytes())


def _read_wav(path):
    with wave.open(path, "rb") as wf:
        channels = wf.getnchannels()
        sr = wf.getframerate()
        raw = wf.readframes(wf.getnframes())
    pcm = np.frombuffer(raw, dtype="<i2").reshape(-1, channels).T  # (C, T)
    waveform = torch.from_numpy(pcm.astype(np.float32) / 32767.0).unsqueeze(0)
    return {"waveform": waveform, "sample_rate": sr}


def _encode_clip(images, fps, out_path, audio_wav=None):
    frames = (images.cpu().numpy().clip(0.0, 1.0) * 255.0).astype(np.uint8)
    height, width = frames.shape[1], frames.shape[2]
    even_w, even_h = width - (width % 2), height - (height % 2)
    if (even_w, even_h) != (width, height):
        frames = frames[:, :even_h, :even_w, :]
        width, height = even_w, even_h

    cmd = [_get_ffmpeg(), "-y",
           "-f", "rawvideo", "-pix_fmt", "rgb24",
           "-s", f"{width}x{height}", "-r", str(fps), "-i", "-"]
    if audio_wav:
        cmd += ["-i", audio_wav]
    cmd += ["-c:v", "libx264", "-pix_fmt", "yuv420p",
            "-preset", "veryfast", "-crf", "17", "-movflags", "+faststart"]
    if audio_wav:
        cmd += ["-c:a", "aac", "-b:a", "192k", "-shortest"]
    cmd += [out_path]

    _pipe_frames_to_ffmpeg(cmd, frames, "storing clip in the vault")
    return width, height, frames.shape[0]


def _decode_clip(path, width, height):
    cmd = [_get_ffmpeg(), "-i", path,
           "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE,
                            stderr=subprocess.DEVNULL)
    raw = proc.stdout.read()
    proc.wait(timeout=120)
    frame_bytes = width * height * 3
    count = len(raw) // frame_bytes
    if count == 0:
        raise RuntimeError(f"could not decode stored clip: {path}")
    arr = np.frombuffer(raw[:count * frame_bytes], dtype=np.uint8)
    arr = arr.reshape(count, height, width, 3).astype(np.float32) / 255.0
    return torch.from_numpy(arr)


_SAMPLER_KEYS = ("steps", "sampler_name", "scheduler", "cfg", "seed", "noise_seed", "denoise")
_MODEL_KEYS = ("ckpt_name", "unet_name", "model_name", "lora_name")


def _resolve(prompt, value, depth=0):
    """A widget value, following a link to a primitive/int node if it was converted to an input."""
    if not isinstance(value, list) or len(value) != 2 or depth > 3:
        return value
    src = prompt.get(str(value[0]), {}).get("inputs", {})
    for k in ("value", "int", "float", "seed", "number", "string"):
        if k in src:
            return _resolve(prompt, src[k], depth + 1)
    return "linked"


# links a sampler's settings arrive through; model/latent/conditioning lead elsewhere
_SKIP_LINKS = {"model", "latent_image", "positive", "negative", "conditioning", "vae", "clip", "samples"}


def _is_sampler(node):
    ct = node.get("class_type", "")
    inputs = node.get("inputs") or {}
    return "SamplerCustom" in ct or ("steps" in inputs and "sampler_name" in inputs)


def _generation_info(prompt):
    """Sampler and model settings found in the prompt that produced this clip.

    SamplerCustomAdvanced keeps nothing itself: sampler_name is on KSamplerSelect,
    steps/scheduler on BasicScheduler, the seed on RandomNoise and cfg on the
    guider (the user's H3 workflows are built this way), so follow its inputs.
    """
    if not isinstance(prompt, dict):
        return {}
    samplers, models = [], []
    for nid, node in prompt.items():
        inputs = node.get("inputs") or {}
        for k in _MODEL_KEYS:
            v = inputs.get(k)
            if isinstance(v, str) and v not in models:
                models.append(v)
        if not _is_sampler(node):
            continue
        title = (node.get("_meta") or {}).get("title") or node.get("class_type", "")
        row = {"node": f"{title} #{nid}"}
        todo, seen = [(nid, 0)], set()
        while todo:
            cur, depth = todo.pop(0)
            if cur in seen or cur not in prompt:
                continue
            seen.add(cur)
            for k, v in (prompt[cur].get("inputs") or {}).items():
                key = "seed" if k == "noise_seed" else k
                if k in _SAMPLER_KEYS and key not in row:
                    row[key] = _resolve(prompt, v)
                elif isinstance(v, list) and len(v) == 2 and depth < 2 and k not in _SKIP_LINKS:
                    todo.append((str(v[0]), depth + 1))
        samplers.append(row)
    return {"samplers": samplers, "models": models}


# When each prompt started, so a stored clip can say how long it took to make.
_prompt_started = {}
try:
    from server import PromptServer as _PS

    _orig_send_sync = _PS.send_sync

    def _send_sync(self, event, data, sid=None):
        if event == "execution_start" and isinstance(data, dict) and data.get("prompt_id"):
            _prompt_started.clear()  # one prompt runs at a time; keep this from growing
            _prompt_started["id"] = data["prompt_id"]
            _prompt_started["t"] = time.time()
        return _orig_send_sync(self, event, data, sid)

    _PS.send_sync = _send_sync
except Exception as _ex:
    print(f"[AijigyasaClipVault] generation time will not be recorded: {_ex}")


def _images_hash(images):
    return (f"{tuple(images.shape)}-{float(images.mean()):.6f}"
            f"-{float(images.std()):.6f}")


# ---- HTTP routes so the frontend can list/delete clips without a queue run ----
try:
    from server import PromptServer
    from aiohttp import web

    _routes = PromptServer.instance.routes

    @_routes.get("/aijigyasa/vault/list")
    async def _vault_list(request):
        name = _safe_name(request.query.get("vault", "default"))
        return web.json_response(_load_manifest(name))

    @_routes.post("/aijigyasa/vault/delete")
    async def _vault_delete(request):
        body = await request.json()
        name = _safe_name(body.get("vault", "default"))
        index = int(body.get("index", -1))
        manifest = _load_manifest(name)
        if 0 <= index < len(manifest["clips"]):
            clip = manifest["clips"].pop(index)
            for key in ("file", "wav"):
                if clip.get(key):
                    try:
                        os.remove(os.path.join(_vault_dir(name), clip[key]))
                    except OSError:
                        pass
            _save_manifest(name, manifest)
        return web.json_response(manifest)

    @_routes.post("/aijigyasa/vault/rename")
    async def _vault_rename(request):
        body = await request.json()
        name = _safe_name(body.get("vault", "default"))
        index = int(body.get("index", -1))
        new = str(body.get("name", "")).strip()[:80]
        manifest = _load_manifest(name)
        if 0 <= index < len(manifest["clips"]):
            if new:
                manifest["clips"][index]["name"] = new
            else:
                manifest["clips"][index].pop("name", None)  # empty resets to "clip N"
            _save_manifest(name, manifest)
        return web.json_response(manifest)

    @_routes.post("/aijigyasa/vault/clear")
    async def _vault_clear(request):
        body = await request.json()
        name = _safe_name(body.get("vault", "default"))
        manifest = _load_manifest(name)
        for clip in manifest["clips"]:
            for key in ("file", "wav"):
                if clip.get(key):
                    try:
                        os.remove(os.path.join(_vault_dir(name), clip[key]))
                    except OSError:
                        pass
        _save_manifest(name, {"clips": []})
        return web.json_response({"clips": []})
except Exception as _ex:
    print(f"[AijigyasaClipVault] routes not registered: {_ex}")


def _wired_outputs(prompt, unique_id):
    """Output slots of this node that some node in the prompt reads, or None if unknown."""
    if not isinstance(prompt, dict) or unique_id is None:
        return None
    me = str(unique_id)
    used = set()
    for node in prompt.values():
        for v in (node.get("inputs") or {}).values():
            if isinstance(v, list) and len(v) == 2 and str(v[0]) == me and isinstance(v[1], int):
                used.add(v[1])
    return used


class AijigyasaClipVault:
    """Store every generation as a persistent clip; view all and output any.

    Clips are saved under ComfyUI's output/aijigyasa_vault/<vault_name>/ so
    they survive restarts. select_clip <= 0 outputs the newest clip.
    """

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "vault_name": ("STRING", {"default": "default"}),
                "select_clip": ("INT", {"default": 0, "min": 0, "max": 9999,
                                        "tooltip": "0 = newest clip, 1 = clip 1, 2 = clip 2 ..."}),
                "fps": ("FLOAT", {"default": 16.0, "min": 1.0, "max": 120.0, "step": 1.0}),
            },
            "optional": {
                "images": ("IMAGE", {"tooltip": "New clip to store. Leave unconnected to only retrieve."}),
                "audio": ("AUDIO",),
            },
            "hidden": {"prompt": "PROMPT", "unique_id": "UNIQUE_ID"},
        }

    RETURN_TYPES = ("IMAGE", "AUDIO", "FLOAT") + ("IMAGE",) * MAX_CLIP_OUTPUTS
    RETURN_NAMES = ("images", "audio", "fps") + tuple(f"clip_{i}" for i in range(1, MAX_CLIP_OUTPUTS + 1))
    FUNCTION = "vault"
    OUTPUT_NODE = True
    CATEGORY = "🟡 AI Jigyasa/💾 Storage"

    @classmethod
    def IS_CHANGED(cls, **kwargs):
        return float("nan")

    def vault(self, vault_name, select_clip, fps, images=None, audio=None, prompt=None, unique_id=None):
        name = _safe_name(vault_name)
        manifest = _load_manifest(name)

        if images is not None:
            new_hash = _images_hash(images)
            hashes = [c.get("hash") for c in manifest["clips"]]
            if new_hash not in hashes:
                stamp = f"{int(time.time())}_{uuid.uuid4().hex[:6]}"
                mp4 = f"clip_{stamp}.mp4"
                wav = None
                if audio is not None:
                    wav = f"clip_{stamp}.wav"
                    try:
                        _save_wav(audio, os.path.join(_vault_dir(name), wav))
                    except Exception as ex:
                        print(f"[AijigyasaClipVault] audio save skipped: {ex}")
                        wav = None
                w, h, n = _encode_clip(
                    images, fps, os.path.join(_vault_dir(name), mp4),
                    audio_wav=os.path.join(_vault_dir(name), wav) if wav else None)
                info = _generation_info(prompt)
                # time from queue start to this node: everything that made the clip
                info["gen_seconds"] = (round(time.time() - _prompt_started["t"], 1)
                                       if _prompt_started.get("t") else None)
                manifest["clips"].append({
                    "file": mp4, "wav": wav, "hash": new_hash, "info": info,
                    "fps": fps, "width": w, "height": h, "frames": n,
                    "time": time.strftime("%Y-%m-%d %H:%M:%S"),
                })
                _save_manifest(name, manifest)

        clips = manifest["clips"]
        if not clips:
            raise RuntimeError(
                "Clip Vault is empty — connect images and run once to store a clip.")

        sel = len(clips) - 1 if select_clip <= 0 else min(select_clip, len(clips)) - 1
        clip = clips[sel]
        vdir = _vault_dir(name)
        out_images = _decode_clip(os.path.join(vdir, clip["file"]),
                                  clip["width"], clip["height"])
        out_audio = None
        if clip.get("wav"):
            try:
                out_audio = _read_wav(os.path.join(vdir, clip["wav"]))
            except Exception as ex:
                print(f"[AijigyasaClipVault] audio read skipped: {ex}")

        # decode only the clip outputs something is wired to; 16 decoded videos would fill RAM
        wired = _wired_outputs(prompt, unique_id)
        per_clip, notes = [], []
        for k in range(MAX_CLIP_OUTPUTS):
            if wired is not None and FIXED_OUTPUTS + k not in wired:
                per_clip.append(None)
                continue
            if k >= len(clips):
                if wired is not None:
                    notes.append(f"clip_{k + 1} is connected but the vault has only {len(clips)} clip(s); "
                                 "that branch was skipped.")
                per_clip.append(ExecutionBlocker(None) if ExecutionBlocker else None)
                continue
            c = clips[k]
            per_clip.append(out_images if k == sel else
                            _decode_clip(os.path.join(vdir, c["file"]), c["width"], c["height"]))
        for n in notes:
            print(f"[AijigyasaClipVault] {n}")

        ui_clips = [{
            "filename": c["file"],
            "subfolder": f"{VAULT_SUBFOLDER}/{name}",
            "type": "output",
            "time": c.get("time", ""),
            "frames": c.get("frames", 0),
            "fps": c.get("fps", fps),
            "name": c.get("name", ""),
            "info": c.get("info", {}),
        } for c in clips]

        return {
            "ui": {"clip_vault": [{"vault": name, "clips": ui_clips, "selected": sel, "notes": notes}]},
            "result": (out_images, out_audio, float(clip.get("fps", fps))) + tuple(per_clip),
        }


NODE_CLASS_MAPPINGS = {"AijigyasaClipVault": AijigyasaClipVault}
NODE_DISPLAY_NAME_MAPPINGS = {"AijigyasaClipVault": "Clip Vault"}
