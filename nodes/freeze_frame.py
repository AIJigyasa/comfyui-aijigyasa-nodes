import torch

from .video_compare import _encode_video, _save_audio_wav


class AijigyasaFreezeFrame:
    """Hold one frame for a duration, extending the clip at that point."""

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "images": ("IMAGE",),
                "fps": ("FLOAT", {"default": 16.0, "min": 1.0, "max": 120.0, "step": 1.0}),
                "freeze_frame": ("INT", {"default": -1, "min": -1, "max": 999999,
                                         "tooltip": "-1 = last frame"}),
                "hold_seconds": ("FLOAT", {"default": 1.0, "min": 0.0, "max": 60.0, "step": 0.1}),
                "audio_mode": (["silence_during_hold", "passthrough"], {
                    "default": "silence_during_hold",
                    "tooltip": "silence_during_hold keeps audio in sync by inserting silence while the frame is held",
                }),
            },
            "optional": {
                "audio": ("AUDIO",),
            },
        }

    RETURN_TYPES = ("IMAGE", "AUDIO", "FLOAT")
    RETURN_NAMES = ("images", "audio", "fps")
    FUNCTION = "freeze"
    OUTPUT_NODE = True
    CATEGORY = "🟡 AI Jigyasa/✂️ Video Edit"

    def freeze(self, images, fps, freeze_frame, hold_seconds, audio_mode, audio=None):
        total = images.shape[0]
        idx = freeze_frame if freeze_frame >= 0 else total - 1
        idx = max(0, min(idx, total - 1))
        hold_frames = int(round(hold_seconds * fps))

        if hold_frames <= 0:
            out = images
        else:
            held = images[idx:idx + 1].repeat(hold_frames, 1, 1, 1)
            out = torch.cat([images[:idx + 1], held, images[idx + 1:]], dim=0)

        out_audio = audio
        if audio is not None and hold_frames > 0 and audio_mode == "silence_during_hold":
            try:
                waveform = audio["waveform"]
                if waveform.ndim == 2:
                    waveform = waveform.unsqueeze(0)
                sr = int(audio["sample_rate"])
                cut = int(round((idx + 1) / fps * sr))
                cut = max(0, min(cut, waveform.shape[-1]))
                silence = torch.zeros(
                    waveform.shape[0], waveform.shape[1],
                    int(round(hold_frames / fps * sr)),
                    dtype=waveform.dtype,
                )
                out_audio = {
                    "waveform": torch.cat(
                        [waveform[..., :cut], silence, waveform[..., cut:]], dim=-1),
                    "sample_rate": sr,
                }
            except Exception as ex:
                print(f"[AijigyasaFreezeFrame] audio pad skipped: {ex}")
                out_audio = audio

        audio_path = _save_audio_wav(out_audio) if out_audio is not None else None
        preview = _encode_video(out, fps, "freeze", audio_path=audio_path)

        return {
            "ui": {"video_preview": [{"video": preview, "has_audio": bool(audio_path)}]},
            "result": (out, out_audio, fps),
        }


NODE_CLASS_MAPPINGS = {"AijigyasaFreezeFrame": AijigyasaFreezeFrame}
NODE_DISPLAY_NAME_MAPPINGS = {"AijigyasaFreezeFrame": "Freeze Frame Hold"}
