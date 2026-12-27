from .video_compare import _encode_video, _save_audio_wav


class AijigyasaVideoTrim:
    """Video viewer bridge with a trim slider.

    Passes images/audio/fps through, cut down to the selected frame range.
    The preview in the node plays only the kept range in real time.
    """

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "images": ("IMAGE",),
                "fps": ("FLOAT", {"default": 16.0, "min": 1.0, "max": 120.0, "step": 1.0}),
                "start_frame": ("INT", {"default": 0, "min": 0, "max": 999999}),
                "end_frame": ("INT", {"default": -1, "min": -1, "max": 999999,
                                      "tooltip": "-1 = last frame"}),
            },
            "optional": {
                "audio": ("AUDIO",),
            },
        }

    RETURN_TYPES = ("IMAGE", "AUDIO", "FLOAT")
    RETURN_NAMES = ("images", "audio", "fps")
    FUNCTION = "trim"
    OUTPUT_NODE = True
    CATEGORY = "🟡 AI Jigyasa/✂️ Video Edit"

    def trim(self, images, fps, start_frame=0, end_frame=-1, audio=None):
        total = images.shape[0]
        start = max(0, min(int(start_frame), total - 1))
        end = int(end_frame)
        if end < 0 or end >= total:
            end = total - 1
        if end < start:
            end = start

        out_images = images[start:end + 1]

        out_audio = audio
        if audio is not None:
            try:
                waveform = audio["waveform"]  # (B, C, T)
                sr = int(audio["sample_rate"])
                s = int(round(start / fps * sr))
                e = int(round((end + 1) / fps * sr))
                out_audio = {"waveform": waveform[..., s:min(e, waveform.shape[-1])],
                             "sample_rate": sr}
            except Exception as ex:
                print(f"[AijigyasaVideoTrim] audio trim skipped: {ex}")
                out_audio = audio

        # preview shows the FULL clip; the frontend restricts playback to the kept range
        audio_path = _save_audio_wav(audio) if audio is not None else None
        preview = _encode_video(images, fps, "trim", audio_path=audio_path)

        return {
            "ui": {
                "video_trim": [{
                    "video": preview,
                    "total_frames": total,
                    "fps": fps,
                    "start": start,
                    "end": end,
                    "has_audio": bool(audio_path),
                }]
            },
            "result": (out_images, out_audio, fps),
        }


NODE_CLASS_MAPPINGS = {"AijigyasaVideoTrim": AijigyasaVideoTrim}
NODE_DISPLAY_NAME_MAPPINGS = {"AijigyasaVideoTrim": "Video Trim Bridge"}
