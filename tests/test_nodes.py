"""End-to-end checks that call each node's real FUNCTION.

Run with ComfyUI's embedded python:
    python_embeded\\python.exe Aijigyasa_nodes\\tests\\test_nodes.py <path to ComfyUI>
"""
import json
import os
import sys
import time
import threading

COMFY = sys.argv[1]
PACK_PARENT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, COMFY)
sys.path.insert(0, PACK_PARENT)
sys.argv = sys.argv[:1]  # keep ComfyUI's arg parser away from ours
# test prompts include Hindi; the Windows console codepage cannot print it
sys.stdout.reconfigure(encoding="utf-8", errors="replace")

import torch  # noqa: E402

import Aijigyasa_nodes.nodes as pack  # noqa: E402
from Aijigyasa_nodes.nodes import video_compare, clip_vault, smart_tail, api_keys  # noqa: E402
import folder_paths  # noqa: E402

FAILS = []


def check(name, cond, detail=""):
    print(("PASS " if cond else "FAIL ") + name + (f"  ({detail})" if detail else ""))
    if not cond:
        FAILS.append(name)


def clip(frames, h, w, seed):
    # distinct content per clip so a test can't pass on identical data
    g = torch.Generator().manual_seed(seed)
    return torch.rand(frames, h, w, 3, generator=g)


def tone(seconds, sr=24000, channels=2, hz=440.0):
    t = torch.arange(int(seconds * sr)) / sr
    wave = 0.2 * torch.sin(2 * torch.pi * hz * t)
    return {"waveform": wave.repeat(1, channels, 1), "sample_rate": sr}


def temp_file(v):
    return os.path.join(folder_paths.get_temp_directory(), v["subfolder"], v["filename"])


def test_grid_shows_every_connected_clip_and_names_dropped_audio():
    node = pack.NODE_CLASS_MAPPINGS["AijigyasaVideoGrid"]()
    out = node.show(
        16.0, "take A, take B",
        images_1=clip(24, 256, 448, 1),
        images_2=clip(40, 448, 256, 2),
        audio_2=tone(2.5),
        images_4=clip(9, 129, 131, 3),   # odd sizes must still encode
        audio_3=tone(1.0),               # audio with no picture
    )
    clips = out["ui"]["video_grid"][0]["clips"]
    notes = out["ui"]["video_grid"][0]["notes"]
    check("grid: every connected images input becomes a tile", [c["slot"] for c in clips] == [1, 2, 4],
          [c["slot"] for c in clips])
    check("grid: labels from the text field, default for the rest",
          [c["label"] for c in clips] == ["take A", "take B", "clip 4"], [c["label"] for c in clips])
    check("grid: audio only marked on the clip that has it",
          [c["has_audio"] for c in clips] == [False, True, False])
    check("grid: audio_3 without images_3 is reported, not silently dropped",
          any("audio_3" in n for n in notes), notes)
    sizes = [os.path.getsize(temp_file(c["video"])) for c in clips]
    check("grid: every tile's mp4 is a real file", all(s > 2000 for s in sizes), sizes)


def test_grid_with_nothing_connected_says_what_to_do():
    node = pack.NODE_CLASS_MAPPINGS["AijigyasaVideoGrid"]()
    try:
        node.show(16.0, "")
        check("grid: empty input raises", False)
    except RuntimeError as e:
        check("grid: empty input raises a message naming the inputs", "images_1" in str(e), str(e))


def test_long_encode_does_not_hang():
    # the hang this guards against: undrained stderr pipe blocks ffmpeg's stdin
    result = {}

    def run():
        try:
            result["v"] = video_compare._encode_video(clip(240, 480, 640, 4), 24.0, "stress")
        except Exception as e:  # noqa: BLE001
            result["e"] = e

    t = threading.Thread(target=run, daemon=True)
    start = time.time()
    t.start()
    t.join(180)
    check("encoder: 240-frame encode finishes (no stdin/stderr deadlock)", not t.is_alive(),
          f"{time.time() - start:.1f}s")
    check("encoder: 240-frame encode produced a file", "v" in result and
          os.path.getsize(temp_file(result["v"])) > 10000, result.get("e"))


def test_ffmpeg_failure_reports_its_own_message():
    # a real .mp4 target, so ffmpeg gets past the muxer and fails on the codec itself
    target = os.path.join(folder_paths.get_temp_directory(), "aij_bad_codec_test.mp4")
    bad = [video_compare._get_ffmpeg(), "-y", "-f", "rawvideo", "-pix_fmt", "rgb24",
           "-s", "64x64", "-i", "-", "-c:v", "no_such_codec", target]
    frames = (clip(5, 64, 64, 5).numpy() * 255).astype("uint8")
    try:
        video_compare._pipe_frames_to_ffmpeg(bad, frames, "in the failure test")
        check("encoder: bad codec raises", False)
    except RuntimeError as e:
        msg = str(e)
        check("encoder: failure message carries ffmpeg's own reason",
              "no_such_codec" in msg, msg[:300])
        check("encoder: a failure of a working ffmpeg is not blamed on installation",
              "installed" not in msg and "libavcodec" not in msg, msg[:300])

    try:
        video_compare._pipe_frames_to_ffmpeg([r"C:\no\such\ffmpeg.exe", "-i", "-"], frames, "in the test")
        check("encoder: missing ffmpeg raises", False)
    except RuntimeError as e:
        check("encoder: a missing ffmpeg is reported as missing", "not found" in str(e), str(e)[:200])


def test_vault_stores_and_returns_distinct_clips():
    node = pack.NODE_CLASS_MAPPINGS["AijigyasaClipVault"]()
    vault = f"_test_{int(time.time())}"
    a, b = clip(12, 128, 160, 6), clip(20, 128, 160, 7)
    node.vault(vault, 0, 12.0, images=a)
    out = node.vault(vault, 0, 12.0, images=b)
    clips = out["ui"]["clip_vault"][0]["clips"]
    check("vault: two different generations stored as two clips", len(clips) == 2, len(clips))
    first = node.vault(vault, 1, 12.0)["result"][0]
    check("vault: select_clip 1 returns the first clip's frame count", first.shape[0] == 12, first.shape)
    vdir = clip_vault._vault_dir(vault)
    for f in os.listdir(vdir):
        os.remove(os.path.join(vdir, f))
    os.rmdir(vdir)


def test_vault_gives_each_stored_clip_its_own_output():
    node = pack.NODE_CLASS_MAPPINGS["AijigyasaClipVault"]()
    vault = f"_test_outs_{int(time.time())}"
    for f, seed in ((10, 11), (14, 12), (18, 13)):
        node.vault(vault, 0, 12.0, images=clip(f, 96, 128, seed))
    # API prompt as ComfyUI sends it: clip_1 (slot 3) and clip_3 (slot 5) wired, and
    # clip_5 (slot 7) wired although the vault has only 3 clips
    prompt = {"9": {"class_type": "AijigyasaClipVault", "inputs": {}},
              "20": {"class_type": "PreviewImage", "inputs": {"images": ["9", 3]}},
              "21": {"class_type": "PreviewImage", "inputs": {"images": ["9", 5]}},
              "22": {"class_type": "PreviewImage", "inputs": {"images": ["9", 7]}}}
    out = node.vault(vault, 0, 12.0, prompt=prompt, unique_id="9")
    res, notes = out["result"], out["ui"]["clip_vault"][0]["notes"]
    check("vault: one output per clip, after the original three", len(res) == 3 + 16, len(res))
    check("vault: clip_1 and clip_3 carry their own different clips",
          res[3].shape[0] == 10 and res[5].shape[0] == 18, (res[3].shape, res[5].shape))
    check("vault: unwired clip outputs are not decoded", res[4] is None, type(res[4]))
    check("vault: a wired output past the last clip is blocked and reported",
          type(res[7]).__name__ == "ExecutionBlocker" and any("clip_5" in n for n in notes), notes)
    check("vault: original images output unchanged (newest clip)", res[0].shape[0] == 18, res[0].shape)
    vdir = clip_vault._vault_dir(vault)
    for f in os.listdir(vdir):
        os.remove(os.path.join(vdir, f))
    os.rmdir(vdir)


def test_vault_tags_clips_with_the_settings_that_made_them():
    import json
    here = os.path.dirname(os.path.abspath(__file__))
    # a real H3 ref2v graph, personal text removed: SamplerCustomAdvanced, whose
    # settings sit on KSamplerSelect / BasicScheduler / RandomNoise
    with open(os.path.join(here, "fixtures", "h3_ref2v_prompt.json"), encoding="utf-8") as f:
        h3 = json.load(f)
    info = clip_vault._generation_info(h3)
    s = info["samplers"][0] if info["samplers"] else {}
    check("vault info: split sampler graph gives sampler, steps, scheduler and seed",
          (s.get("sampler_name"), s.get("steps"), s.get("scheduler"), s.get("seed")) ==
          ("lcm", 6, "simple", 261662374822964), s)
    check("vault info: exactly one sampler found (the scheduler is not counted as one)",
          len(info["samplers"]) == 1, info["samplers"])
    check("vault info: model and lora are named",
          any("ref2va" in m for m in info["models"]) and any("lora" in m.lower() or "flex" in m for m in info["models"]),
          info["models"])

    classic = {"3": {"class_type": "KSampler", "inputs": {"steps": ["7", 0], "sampler_name": "euler",
                                                          "scheduler": "karras", "cfg": 4.5, "seed": 12,
                                                          "model": ["4", 0]}},
               "7": {"class_type": "PrimitiveInt", "inputs": {"value": 30}},
               "4": {"class_type": "CheckpointLoaderSimple", "inputs": {"ckpt_name": "sdxl.safetensors"}}}
    s = clip_vault._generation_info(classic)["samplers"][0]
    check("vault info: KSampler steps converted to an input are read through the primitive",
          s.get("steps") == 30 and s.get("cfg") == 4.5, s)

    node = pack.NODE_CLASS_MAPPINGS["AijigyasaClipVault"]()
    vault = f"_test_info_{int(time.time())}"
    clip_vault._prompt_started.update(id="p1", t=time.time() - 95.0)
    out = node.vault(vault, 0, 12.0, images=clip(8, 64, 64, 21), prompt=h3, unique_id="152")
    c = out["ui"]["clip_vault"][0]["clips"][0]
    check("vault info: stored clip carries its settings and generation time",
          c["info"]["samplers"][0]["sampler_name"] == "lcm" and 94 <= c["info"]["gen_seconds"] <= 120, c["info"])
    m = clip_vault._load_manifest(vault)
    m["clips"][0]["name"] = "hero take"
    clip_vault._save_manifest(vault, m)
    c = node.vault(vault, 0, 12.0)["ui"]["clip_vault"][0]["clips"][0]
    check("vault: a renamed clip keeps its name", c["name"] == "hero take", c["name"])
    vdir = clip_vault._vault_dir(vault)
    for f in os.listdir(vdir):
        os.remove(os.path.join(vdir, f))
    os.rmdir(vdir)


def test_api_key_vault_never_lets_the_key_out():
    import json
    import tempfile
    d1, d2 = tempfile.mkdtemp(), tempfile.mkdtemp()
    os.environ["AIJIGYASA_KEYS_DIR"] = d1  # never touch the user's real vault
    secret = "sk-test-" + os.urandom(12).hex()  # distinct per run
    api_keys.set_key("  openai  main ", secret, "aij_test_key")
    node = pack.NODE_CLASS_MAPPINGS["AijigyasaApiKey"]()

    check("keys: node outputs the stored key by name", node.get("openai main")[0] == secret)
    raw = open(os.path.join(d1, api_keys.KEYS_FILE), encoding="utf-8").read()
    check("keys: the file on disk does not contain the key in readable form", secret not in raw and
          secret.encode().hex() not in raw)
    import base64
    blob = json.loads(raw)["keys"]["openai main"]["data"]
    check("keys: on Windows the file holds a DPAPI blob, not base64 of the key",
          secret.encode() not in base64.b64decode(blob), json.loads(raw)["keys"]["openai main"].get("enc"))
    lst = json.dumps(api_keys.listing())
    check("keys: what the browser receives has no key", secret not in lst and secret[:-4] not in lst, lst[:200])
    check("keys: what the node defines in the workflow has no key",
          secret not in json.dumps(type(node).INPUT_TYPES()))
    check("keys: cache check value does not contain the key", secret not in str(type(node).IS_CHANGED("openai main")))
    check("keys: env variable is set for nodes that read the environment",
          os.environ.get("AIJ_TEST_KEY") == secret, os.environ.get("AIJ_TEST_KEY", "")[:8])

    api_keys.set_key("openai main", None, "")
    check("keys: editing only the env var keeps the key", node.get("openai main")[0] == secret)
    try:
        node.get("gemini")
        check("keys: a missing name raises", False)
    except RuntimeError as e:
        check("keys: a shared workflow's missing key names the key and what to do",
              "gemini" in str(e) and "add a key" in str(e), str(e))

    try:
        api_keys.move_vault(d2)
        check("keys: move refuses while AIJIGYASA_KEYS_DIR pins the folder", False)
    except ValueError as e:
        check("keys: move refuses while AIJIGYASA_KEYS_DIR pins the folder (else every key vanishes)",
              node.get("openai main")[0] == secret and "AIJIGYASA_KEYS_DIR" in str(e), str(e))

    # the real move path: folder chosen in the UI, remembered in a pointer file (a temp one here)
    os.environ.pop("AIJIGYASA_KEYS_DIR", None)
    real_pointer, real_default = api_keys._pointer_path, api_keys.DEFAULT_DIR
    api_keys._pointer_path = lambda: os.path.join(d1, "pointer.txt")
    api_keys.DEFAULT_DIR = d1
    pack_dir = os.path.dirname(os.path.dirname(api_keys.__file__))
    for bad in (pack_dir, os.path.join(pack_dir, "web"), os.path.join(d2, "custom_nodes", "x")):
        try:
            api_keys.move_vault(bad)
            check("keys: the vault cannot be moved where an upload would take it", False, bad)
        except ValueError as e:
            check("keys: the vault cannot be moved where an upload would take it",
                  "upload" in str(e) and node.get("openai main")[0] == secret
                  and not os.path.exists(os.path.join(bad, api_keys.KEYS_FILE)), str(e))
    api_keys.move_vault(d2)
    check("keys: moving the vault keeps the key and leaves no copy behind",
          node.get("openai main")[0] == secret and not os.path.exists(os.path.join(d1, api_keys.KEYS_FILE)))
    api_keys.delete_key("openai main")
    check("keys: deleted key is gone", api_keys.get_value("openai main") is None)
    api_keys._pointer_path, api_keys.DEFAULT_DIR = real_pointer, real_default
    os.environ.pop("AIJ_TEST_KEY", None)


def test_api_key_vault_model_dropdown_gives_ids_the_api_accepts():
    import json
    import tempfile
    import urllib.error
    d = tempfile.mkdtemp()
    os.environ["AIJIGYASA_KEYS_DIR"] = d
    real_http = api_keys._http_json
    calls = []
    # set_key exports fake keys into os.environ; put the real ones back afterwards
    env_names = ("GOOGLE_API_KEY", "OPENROUTER_API_KEY", "OPENAI_API_KEY")
    saved_env = {v: os.environ.get(v) for v in env_names}

    # shaped like the real replies: Gemini names carry "models/", come in pages, and
    # include embedding models that cannot generate text
    def fake_http(req, timeout=20):
        url = req.full_url
        calls.append((url, dict(req.header_items())))
        if "generativelanguage" in url and "pageToken" not in url:
            return {"models": [
                {"name": "models/gemini-2.5-pro", "supportedGenerationMethods": ["generateContent", "countTokens"]},
                {"name": "models/text-embedding-004", "supportedGenerationMethods": ["embedContent"]}],
                "nextPageToken": "p2"}
        if "generativelanguage" in url:
            return {"models": [{"name": "models/gemini-2.0-flash", "supportedGenerationMethods": ["generateContent"]}]}
        if "openrouter" in url:
            return {"data": [{"id": "anthropic/claude-sonnet-5"}, {"id": "google/gemini-2.5-pro"}]}
        if "api.openai.com" in url:
            raise RuntimeError("HTTP 401 from https://api.openai.com/v1/models. The key was rejected: check it")
        raise AssertionError(url)

    api_keys._http_json = fake_http
    try:
        gkey = "AIza" + os.urandom(10).hex()
        api_keys.set_key("Gemini", gkey, "GOOGLE_API_KEY")
        api_keys.set_key("Open router", "sk-or-" + os.urandom(10).hex(), "OPENROUTER_API_KEY")
        rows = {r["name"]: r for r in api_keys.listing()["keys"]}
        check("keys: provider guessed from the key's name and env var (as the user named theirs)",
              rows["Gemini"]["provider"] == "gemini" and rows["Open router"]["provider"] == "openrouter",
              {k: v["provider"] for k, v in rows.items()})

        n = api_keys.refresh_models("Gemini")
        models = api_keys.listing()["keys"][0]["models"]
        check("keys: Gemini models lose the 'models/' prefix H3 would double in its URL",
              models == ["gemini-2.0-flash", "gemini-2.5-pro"], models)
        check("keys: embedding-only models are left out", "text-embedding-004" not in models)
        check("keys: the key travels in a header, never in the URL",
              all(gkey not in u for u, _ in calls) and any(gkey in h.values() for _, h in calls))

        api_keys.refresh_models("Open router")
        node = pack.NODE_CLASS_MAPPINGS["AijigyasaApiKey"]()
        out = node.get("Open router", "anthropic/claude-sonnet-5")
        check("keys: model output carries the chosen model id", out[1] == "anthropic/claude-sonnet-5", out[1])
        check("keys: '(provider default)' sends an empty model so the next node uses its own default",
              node.get("Gemini", api_keys.DEFAULT_MODEL)[1] == "")
        check("keys: api_key stays output 0, model is appended (saved links keep working)",
              type(node).RETURN_NAMES == ("api_key", "model"))
        check("keys: model dropdown offers fetched models",
              "gemini-2.5-pro" in type(node).INPUT_TYPES()["required"]["model"][0])

        api_keys.set_key("OpenAI", "sk-" + os.urandom(10).hex(), "OPENAI_API_KEY")
        api_keys.set_key("OpenAI", None, None, "openai", None)
        before = [r for r in api_keys.listing()["keys"] if r["name"] == "OpenAI"][0]["models"]
        try:
            api_keys.refresh_models("OpenAI")
            check("keys: a rejected key raises", False)
        except RuntimeError as e:
            after = [r for r in api_keys.listing()["keys"] if r["name"] == "OpenAI"][0]["models"]
            check("keys: a rejected key says so and leaves the model list alone",
                  "rejected" in str(e) and before == after, str(e))

        api_keys.set_key("local llm", "x" * 16, "", "other", "llama-3.3, qwen3:32b,, llama-3.3")
        r = [r for r in api_keys.listing()["keys"] if r["name"] == "local llm"][0]
        check("keys: 'other' provider takes typed model names, cleaned and de-duplicated",
              r["models"] == ["llama-3.3", "qwen3:32b"] and r["models_source"] == "typed", r["models"])
        lst = json.dumps(api_keys.listing())
        check("keys: listing with providers and models still carries no key", gkey not in lst)
    finally:
        api_keys._http_json = real_http
        for v, old in saved_env.items():
            if old is None:
                os.environ.pop(v, None)
            else:
                os.environ[v] = old
        os.environ.pop("AIJIGYASA_KEYS_DIR", None)


def test_prompt_picker_outputs_the_prompt_of_the_chosen_label():
    import json
    node = pack.NODE_CLASS_MAPPINGS["AijigyasaPromptPicker"]()
    # realistic prompts: multi-line, <Subject 1> brackets, Hindi, quotes; each distinct
    opts = [{"label": "Dawn rooftop", "prompt": "<Subject 1> stands on a rooftop at dawn.\nSlow push-in, warm haze."},
            {"label": "Rain chase", "prompt": 'Neon street, heavy rain. <Subject 1> runs; she shouts "रुको!"'},
            {"label": "Studio", "prompt": "Plain grey studio backdrop, soft key light."}]
    e = json.dumps(opts)
    p, label = node.pick("Rain chase", e)["result"]
    check("picker: the chosen label's prompt comes out byte for byte", p == opts[1]["prompt"] and label == "Rain chase", p)
    check("picker: a different choice gives a different prompt", node.pick("Studio", e)["result"][0] == opts[2]["prompt"])

    for choice, raw, needle, name in [
        ("Old name", e, "not one of its options", "a renamed/deleted choice names the options"),
        ("x", "[]", "no options yet", "no options says how to add one"),
        ("A", json.dumps([{"label": "A", "prompt": "one"}, {"label": "A", "prompt": "two"}]), "rename one",
         "duplicate labels are refused, not resolved by guessing"),
        ("A", json.dumps([{"label": "A", "prompt": "   "}]), "no prompt text", "an empty prompt is refused"),
        ("A", "{not json", "not valid JSON", "corrupt saved options are reported"),
    ]:
        try:
            node.pick(choice, raw)
            check(f"picker: {name}", False)
        except RuntimeError as ex:
            check(f"picker: {name}", needle in str(ex), str(ex))
    check("picker: any label passes validation (options are per workflow)",
          type(node).VALIDATE_INPUTS("anything", "[]") is True)


def photo(which, h=384, w=256):
    # real photos: synthetic noise has no faces and no real colour. Name three files in ComfyUI's input
    # folder, e.g. AIJ_TEST_PHOTOS="face.jpg;another_face.jpg;sharp_texture.jpg"
    import numpy as np
    from PIL import Image
    name = os.environ["AIJ_TEST_PHOTOS"].split(";")[which]
    im = Image.open(os.path.join(folder_paths.get_input_directory(), name)).convert("RGB").resize((w, h))
    return torch.from_numpy(np.asarray(im).astype("float32") / 255.0)


def needs_photos(test):
    def run():
        if os.environ.get("AIJ_TEST_PHOTOS"):
            test()
        else:
            print(f"SKIP {test.__name__} (set AIJ_TEST_PHOTOS)")
    return run


def blur(img, k=9):
    x = img.permute(2, 0, 1).unsqueeze(0)
    x = torch.nn.functional.avg_pool2d(x, k, stride=1, padding=k // 2, count_include_pad=False)
    return x[0].permute(1, 2, 0)


def region_sat(frames, side):
    w = frames.shape[2] // 2
    part = frames[:, :, :w] if side == "left" else frames[:, :, w:]
    return (part.max(-1).values - part.min(-1).values).mean().item()


@needs_photos
def test_drift_guard_restores_a_region_that_faded_while_the_rest_did_not():
    base = photo(0)
    frames = []
    for i in range(48):
        f = base.clone()
        k = i / 47
        gray = f[:, :128].mean(-1, keepdim=True)
        # only the left half drifts: 35% less saturated and 20% darker by the end (typical i2v)
        f[:, :128] = (gray + (f[:, :128] - gray) * (1 - 0.35 * k)) * (1 - 0.2 * k)
        frames.append(f)
    clip_in = torch.stack(frames)
    node = pack.NODE_CLASS_MAPPINGS["AijigyasaDriftGuard"]()
    local, report = node.guard(clip_in, 0, 4, 1.0, 5, 0.6, 4)["result"]
    whole, _ = node.guard(clip_in, 0, 1, 1.0, 5, 0.6, 4)["result"]
    ref = region_sat(clip_in[:1], "left")
    err = lambda c: abs(region_sat(c[-6:], "left") - ref)  # noqa: E731
    check("drift guard: faded region's saturation is restored", err(local) < 0.35 * err(clip_in),
          f"before {err(clip_in):.3f} after {err(local):.3f}")
    check("drift guard: regional match beats whole-image match", err(local) < err(whole),
          f"grid4 {err(local):.3f} grid1 {err(whole):.3f}")
    right_change = (local[-6:, :, 160:] - clip_in[-6:, :, 160:]).abs().mean().item()
    check("drift guard: the region that never drifted is left alone", right_change < 0.03, f"{right_change:.4f}")
    check("drift guard: report names every segment", report.count("frames ") == 4, report)


@needs_photos
def test_drift_guard_does_not_touch_a_clip_with_no_drift():
    still = photo(1).unsqueeze(0).repeat(20, 1, 1, 1)
    node = pack.NODE_CLASS_MAPPINGS["AijigyasaDriftGuard"]()
    out = node.guard(still, 0, 4, 1.0, 9, 0.35, 2)["result"][0]
    diff = (out - still).abs().max().item()
    check("drift guard: an undrifted clip comes out unchanged", diff < 0.01, f"max diff {diff:.4f}")
    out = node.guard(still, 999, 4, 1.0, 9, 0.35, 2)["result"][1]
    check("drift guard: an out-of-range reference frame is reported", "reference_frame 999" in out, out)


@needs_photos
def test_tail_frame_prefers_the_sharp_face_over_the_literal_last_frame():
    face = photo(0)
    texture = photo(2)  # very sharp, no face
    frames = [blur(face)] * 10 + [texture, face, blur(face), blur(face, 15)]
    clip_in = torch.stack(frames)
    node = pack.NODE_CLASS_MAPPINGS["AijigyasaSmartTailFrame"]()
    tail, trimmed, idx, report = node.pick(clip_in, 6, "sharp + face", 0.15)["result"]
    check("tail frame: picks the sharp face, not the blurred last frame or the faceless texture",
          idx == 11, report)
    check("tail frame: trimmed clip ends exactly at the picked frame",
          trimmed.shape[0] == idx + 1 and torch.equal(trimmed[-1], tail[0]), trimmed.shape)
    check("tail frame: report says how many trailing frames were removed", "2 trailing frame" in report, report)

    _, _, idx2, rep2 = node.pick(clip_in, 6, "sharpest only", 0.0)["result"]
    sharp_pick = max(range(8, 14), key=lambda i: smart_tail._sharpness(clip_in[i].mean(-1)))
    check("tail frame: sharpest only ignores faces", idx2 == sharp_pick, rep2)

    _, _, idx3, rep3 = node.pick(torch.stack([blur(texture)] * 5 + [texture]), 4, "sharp + face", 0.15)["result"]
    check("tail frame: a shot with no face says so and still picks", idx3 == 5 and "no face" in rep3, rep3)


def test_multi_prompt_sends_the_queued_prompt_and_stops_when_done():
    n = pack.NODE_CLASS_MAPPINGS["AijigyasaMultiPrompt"]()
    items = json.dumps([{"id": "a", "text": "a red fox, snow", "done": True},
                        {"id": "b", "text": "पुरानी दिल्ली की गली", "done": False},
                        {"id": "c", "text": "   ", "done": False},
                        {"id": "d", "text": "neon rain, 35mm", "done": False}])

    def fails(current, entries=items):
        try:
            n.next_prompt("in order", entries, current)
        except RuntimeError as e:
            return str(e)
        return ""

    check("multi prompt: sends the prompt the panel queued",
          n.next_prompt("random", items, "d")[0] == "neon rain, 35mm")
    check("multi prompt: through the API it takes the first unticked one",
          n.next_prompt("in order", items, "")[0] == "पुरानी दिल्ली की गली")
    check("multi prompt: stops with a reason when nothing is left", "nothing left to queue" in fails("__done__"))
    check("multi prompt: a prompt deleted after queueing is reported", "deleted or emptied" in fails("zzz"))
    check("multi prompt: an empty list says what to do", "Add some" in fails("", "[]"))
    check("multi prompt: a damaged list is reported", "damaged" in fails("", "[1]"))


def test_web_scripts():
    import shutil
    import subprocess
    js = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "web", "js")

    def read(name):
        with open(os.path.join(js, name), encoding="utf-8") as f:
            return f.read()

    node = shutil.which("node")
    if not node:
        print("SKIP web scripts parse (node.js not installed)")
    for name in sorted(os.listdir(js)) if node else []:
        if name.endswith(".js"):
            r = subprocess.run([node, "--input-type=module", "--check"], input=read(name).encode("utf-8"),
                               capture_output=True, timeout=60)
            check(f"a node panel never appears: {name} parses", r.returncode == 0,
                  r.stderr.decode("utf-8", "replace")[:300])
    for name in ("video_compare", "video_grid", "video_preview", "video_trim", "color_grade"):
        src = read(name + ".js")
        check(f"video player shows no picture in Nodes 2.0: {name}",
              "aspectRatio" in src or "aspect-ratio" in src)
    check("new Clip Vault node is very tall", "removed * (" in read("clip_vault.js"))


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_") and callable(fn):
            try:
                fn()
            except Exception as e:  # noqa: BLE001
                check(name, False, f"raised {type(e).__name__}: {e}")
    print(f"\n{len(FAILS)} failed" if FAILS else "\nall passed")
    sys.exit(1 if FAILS else 0)
