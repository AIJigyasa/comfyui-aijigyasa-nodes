import torch

from .video_compare import _encode_video, _save_audio_wav

# NOTE: the order of operations here MUST stay in sync with the SVG filter
# chain in web/js/color_grade.js: match -> temperature/tint -> saturation
# -> brightness -> contrast -> gamma


def _apply_grade(images, temperature, tint, saturation, brightness, contrast, gamma):
    x = images.clone()

    if temperature != 0.0:
        x[..., 0] = x[..., 0] * (1 + temperature / 200.0)
        x[..., 2] = x[..., 2] * (1 - temperature / 200.0)
    if tint != 0.0:
        x[..., 1] = x[..., 1] * (1 + tint / 200.0)

    if saturation != 100.0:
        lum = (x[..., 0] * 0.299 + x[..., 1] * 0.587 + x[..., 2] * 0.114).unsqueeze(-1)
        x = lum + (x - lum) * (saturation / 100.0)

    if brightness != 0.0:
        x = x * (1 + brightness / 100.0)
    if contrast != 0.0:
        x = (x - 0.5) * (1 + contrast / 100.0) + 0.5

    x = x.clamp(0.0, 1.0)
    if gamma != 1.0:
        x = x.pow(1.0 / max(0.01, gamma))
    return x.clamp(0.0, 1.0)


def _match_reference(images, reference):
    """Per-channel mean/std color transfer from reference to images."""
    x = images.clone()
    for c in range(min(3, x.shape[-1])):
        src, ref = x[..., c], reference[..., c]
        s_std = src.std().clamp(min=1e-5)
        x[..., c] = (src - src.mean()) / s_std * ref.std() + ref.mean()
    return x.clamp(0.0, 1.0)


class AijigyasaColorGrade:
    """Color grade bridge with realtime preview in the node."""

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "images": ("IMAGE",),
                "fps": ("FLOAT", {"default": 16.0, "min": 1.0, "max": 120.0, "step": 1.0}),
                "temperature": ("FLOAT", {"default": 0.0, "min": -100.0, "max": 100.0,
                                          "step": 1.0, "display": "slider"}),
                "tint": ("FLOAT", {"default": 0.0, "min": -100.0, "max": 100.0,
                                   "step": 1.0, "display": "slider"}),
                "saturation": ("FLOAT", {"default": 100.0, "min": 0.0, "max": 200.0,
                                         "step": 1.0, "display": "slider"}),
                "brightness": ("FLOAT", {"default": 0.0, "min": -100.0, "max": 100.0,
                                         "step": 1.0, "display": "slider"}),
                "contrast": ("FLOAT", {"default": 0.0, "min": -100.0, "max": 100.0,
                                       "step": 1.0, "display": "slider"}),
                "gamma": ("FLOAT", {"default": 1.0, "min": 0.2, "max": 3.0,
                                    "step": 0.05, "display": "slider"}),
                "match_reference": ("BOOLEAN", {"default": False,
                                                "tooltip": "Match colors to the reference input before grading"}),
            },
            "optional": {
                "reference": ("IMAGE",),
                "audio": ("AUDIO",),
            },
        }

    RETURN_TYPES = ("IMAGE", "AUDIO", "FLOAT")
    RETURN_NAMES = ("images", "audio", "fps")
    FUNCTION = "grade"
    OUTPUT_NODE = True
    CATEGORY = "🟡 AI Jigyasa/🎨 Color"

    def grade(self, images, fps, temperature, tint, saturation, brightness,
              contrast, gamma, match_reference, reference=None, audio=None):
        x = images
        if match_reference and reference is not None:
            x = _match_reference(x, reference)

        out = _apply_grade(x, temperature, tint, saturation, brightness, contrast, gamma)

        # the preview video is the UNGRADED (but reference-matched) clip;
        # the frontend applies the grade live via an SVG filter as sliders move
        audio_path = _save_audio_wav(audio) if audio is not None else None
        preview = _encode_video(x, fps, "grade", audio_path=audio_path)

        return {
            "ui": {"color_grade": [{"video": preview, "has_audio": bool(audio_path)}]},
            "result": (out, audio, fps),
        }


NODE_CLASS_MAPPINGS = {"AijigyasaColorGrade": AijigyasaColorGrade}
NODE_DISPLAY_NAME_MAPPINGS = {"AijigyasaColorGrade": "Color Grade Bridge"}
