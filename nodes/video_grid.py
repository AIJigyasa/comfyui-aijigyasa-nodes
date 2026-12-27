from .video_compare import _encode_video, _save_audio_wav

MAX_CLIPS = 4


class AijigyasaVideoGrid:
    """Play up to four clips in a synced grid to pick the best take."""

    @classmethod
    def INPUT_TYPES(cls):
        optional = {}
        for i in range(1, MAX_CLIPS + 1):
            optional[f"images_{i}"] = ("IMAGE",)
            optional[f"audio_{i}"] = ("AUDIO",)
        return {
            "required": {
                "fps": ("FLOAT", {"default": 16.0, "min": 1.0, "max": 120.0, "step": 1.0}),
                "labels": ("STRING", {
                    "default": "",
                    "tooltip": "Optional names for the tiles, comma separated, e.g. seed 1, seed 2, upscaled",
                }),
            },
            "optional": optional,
        }

    RETURN_TYPES = ()
    FUNCTION = "show"
    OUTPUT_NODE = True
    CATEGORY = "🟡 AI Jigyasa/🎬 Video Preview"

    def show(self, fps, labels="", **kwargs):
        names = [s.strip() for s in str(labels).split(",")]
        clips, notes = [], []
        for i in range(1, MAX_CLIPS + 1):
            images = kwargs.get(f"images_{i}")
            audio = kwargs.get(f"audio_{i}")
            if images is None:
                # audio with no picture has nowhere to play; say so instead of dropping it
                if audio is not None:
                    notes.append(f"audio_{i} is connected but images_{i} is not, so it is not shown")
                continue
            label = names[i - 1] if i - 1 < len(names) and names[i - 1] else f"clip {i}"
            audio_path = _save_audio_wav(audio) if audio is not None else None
            video = _encode_video(images, fps, f"grid{i}", audio_path=audio_path)
            clips.append({
                "slot": i, "label": label, "video": video,
                "has_audio": bool(audio_path),
                "frames": int(images.shape[0]),
                "width": int(images.shape[2]), "height": int(images.shape[1]),
            })

        if not clips:
            raise RuntimeError(
                "Video Grid has nothing to show: connect at least one images_1..images_4 input.")
        for n in notes:
            print(f"[AijigyasaVideoGrid] {n}")

        return {"ui": {"video_grid": [{"clips": clips, "fps": fps, "notes": notes}]}}


NODE_CLASS_MAPPINGS = {"AijigyasaVideoGrid": AijigyasaVideoGrid}
NODE_DISPLAY_NAME_MAPPINGS = {"AijigyasaVideoGrid": "Video Grid Viewer"}
