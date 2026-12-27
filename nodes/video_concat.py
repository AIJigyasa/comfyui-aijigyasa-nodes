import torch
import torch.nn.functional as F

from .video_compare import _encode_video, _save_audio_wav

TRANSITIONS = [
    "cut",
    "crossfade",
    "dip_to_black",
    "dip_to_white",
    "wipe_left",
    "wipe_right",
    "wipe_up",
    "wipe_down",
    "slide_left",
    "slide_right",
]


def _resize_batch(images, width, height):
    if images.shape[2] == width and images.shape[1] == height:
        return images
    x = images.permute(0, 3, 1, 2)
    x = F.interpolate(x, size=(height, width), mode="bilinear", align_corners=False)
    return x.permute(0, 2, 3, 1)


def _blend_frame(fa, fb, alpha, transition):
    h, w = fa.shape[0], fa.shape[1]
    if transition == "crossfade":
        return fa * (1 - alpha) + fb * alpha
    if transition == "dip_to_black":
        return fa * (1 - alpha * 2) if alpha < 0.5 else fb * (alpha * 2 - 1)
    if transition == "dip_to_white":
        white = torch.ones_like(fa)
        if alpha < 0.5:
            return fa * (1 - alpha * 2) + white * (alpha * 2)
        return white * (2 - alpha * 2) + fb * (alpha * 2 - 1)
    if transition in ("wipe_left", "wipe_right", "wipe_up", "wipe_down"):
        out = fa.clone()
        if transition == "wipe_right":
            edge = int(alpha * w)
            out[:, :edge, :] = fb[:, :edge, :]
        elif transition == "wipe_left":
            edge = int((1 - alpha) * w)
            out[:, edge:, :] = fb[:, edge:, :]
        elif transition == "wipe_down":
            edge = int(alpha * h)
            out[:edge, :, :] = fb[:edge, :, :]
        else:  # wipe_up
            edge = int((1 - alpha) * h)
            out[edge:, :, :] = fb[edge:, :, :]
        return out
    if transition in ("slide_left", "slide_right"):
        off = int(alpha * w)
        if off <= 0:
            return fa
        if off >= w:
            return fb
        if transition == "slide_left":
            # A pushed out to the left, B slides in from the right
            return torch.cat([fa[:, off:, :], fb[:, :off, :]], dim=1)
        # slide_right: A pushed out right, B slides in from the left
        return torch.cat([fb[:, w - off:, :], fa[:, :w - off, :]], dim=1)
    return fb  # fallback


def _match_channels(wave, channels):
    if wave.shape[1] == channels:
        return wave
    if wave.shape[1] == 1:
        return wave.repeat(1, channels, 1)
    return wave.mean(dim=1, keepdim=True).repeat(1, channels, 1)


def _concat_audio(audio_a, audio_b, overlap_seconds):
    if audio_a is None and audio_b is None:
        return None
    try:
        import torchaudio
        sr = None
        waves = []
        for audio in (audio_a, audio_b):
            if audio is None:
                waves.append(None)
                continue
            w = audio["waveform"]
            if w.ndim == 2:
                w = w.unsqueeze(0)
            asr = int(audio["sample_rate"])
            if sr is None:
                sr = asr
            elif asr != sr:
                w = torchaudio.functional.resample(w, asr, sr)
            waves.append(w.cpu().to(torch.float32))
        if sr is None:
            return None
        channels = max(w.shape[1] for w in waves if w is not None)
        waves = [
            _match_channels(w, channels) if w is not None
            else torch.zeros(1, channels, 1)
            for w in waves
        ]
        wa, wb = waves
        ov = int(round(overlap_seconds * sr))
        ov = max(0, min(ov, wa.shape[-1], wb.shape[-1]))
        if ov == 0:
            out = torch.cat([wa, wb], dim=-1)
        else:
            fade_out = torch.linspace(1, 0, ov).view(1, 1, ov)
            fade_in = torch.linspace(0, 1, ov).view(1, 1, ov)
            mid = wa[..., -ov:] * fade_out + wb[..., :ov] * fade_in
            out = torch.cat([wa[..., :-ov], mid, wb[..., ov:]], dim=-1)
        return {"waveform": out, "sample_rate": sr}
    except Exception as ex:
        print(f"[AijigyasaVideoConcat] audio concat skipped: {ex}")
        return audio_a or audio_b


class AijigyasaVideoConcat:
    """Join two clips into one, with a transition between them."""

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "images_a": ("IMAGE",),
                "images_b": ("IMAGE",),
                "fps": ("FLOAT", {"default": 16.0, "min": 1.0, "max": 120.0, "step": 1.0}),
                "transition": (TRANSITIONS, {"default": "crossfade"}),
                "transition_seconds": ("FLOAT", {"default": 0.5, "min": 0.0, "max": 5.0, "step": 0.1}),
            },
            "optional": {
                "audio_a": ("AUDIO",),
                "audio_b": ("AUDIO",),
            },
        }

    RETURN_TYPES = ("IMAGE", "AUDIO", "FLOAT")
    RETURN_NAMES = ("images", "audio", "fps")
    FUNCTION = "concat"
    OUTPUT_NODE = True
    CATEGORY = "🟡 AI Jigyasa/✂️ Video Edit"

    def concat(self, images_a, images_b, fps, transition, transition_seconds,
               audio_a=None, audio_b=None):
        # B is conformed to A's resolution
        h, w = images_a.shape[1], images_a.shape[2]
        images_b = _resize_batch(images_b.to(images_a.device), w, h)

        t_frames = int(round(transition_seconds * fps))
        if transition == "cut":
            t_frames = 0
        t_frames = min(t_frames, images_a.shape[0], images_b.shape[0])

        if t_frames <= 0:
            out = torch.cat([images_a, images_b], dim=0)
            overlap_seconds = 0.0
        else:
            blended = []
            for i in range(t_frames):
                alpha = (i + 1) / (t_frames + 1)
                fa = images_a[images_a.shape[0] - t_frames + i]
                fb = images_b[i]
                blended.append(_blend_frame(fa, fb, alpha, transition).unsqueeze(0))
            out = torch.cat(
                [images_a[:-t_frames], torch.cat(blended, dim=0), images_b[t_frames:]],
                dim=0,
            )
            overlap_seconds = t_frames / fps

        out_audio = _concat_audio(audio_a, audio_b, overlap_seconds)

        audio_path = _save_audio_wav(out_audio) if out_audio is not None else None
        preview = _encode_video(out, fps, "concat", audio_path=audio_path)

        return {
            "ui": {"video_preview": [{"video": preview, "has_audio": bool(audio_path)}]},
            "result": (out, out_audio, fps),
        }


NODE_CLASS_MAPPINGS = {"AijigyasaVideoConcat": AijigyasaVideoConcat}
NODE_DISPLAY_NAME_MAPPINGS = {"AijigyasaVideoConcat": "Video Concat + Transition"}
