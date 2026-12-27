import os
import subprocess
import uuid

import numpy as np

import folder_paths


def _get_ffmpeg():
    try:
        import imageio_ffmpeg
        return imageio_ffmpeg.get_ffmpeg_exe()
    except Exception:
        return "ffmpeg"


def _temp_dir():
    subfolder = "aijigyasa_compare"
    out_dir = os.path.join(folder_paths.get_temp_directory(), subfolder)
    os.makedirs(out_dir, exist_ok=True)
    return subfolder, out_dir


def _save_audio_wav(audio):
    """Save a ComfyUI AUDIO dict to a temp wav file, return its path or None.

    Uses the stdlib wave module (PCM16) — torchaudio.save is avoided because it
    can require a working torchcodec/ffmpeg-dll setup, which many installs lack.
    """
    try:
        import wave

        waveform = audio["waveform"]  # (B, C, T)
        sample_rate = int(audio["sample_rate"])
        if waveform.ndim == 3:
            waveform = waveform[0]
        data = waveform.cpu().float().numpy()  # (C, T)
        pcm = (np.clip(data, -1.0, 1.0) * 32767.0).astype("<i2")
        interleaved = pcm.T.reshape(-1)  # (T, C) -> flat

        _, out_dir = _temp_dir()
        path = os.path.join(out_dir, f"audio_{uuid.uuid4().hex[:8]}.wav")
        with wave.open(path, "wb") as wf:
            wf.setnchannels(pcm.shape[0])
            wf.setsampwidth(2)
            wf.setframerate(sample_rate)
            wf.writeframes(interleaved.tobytes())
        return path
    except Exception as e:
        print(f"[AijigyasaVideoCompare] could not save audio, skipping: {e}")
        return None


def _encode_video(images, fps, tag, audio_path=None, scale_to=None):
    """Encode a (B,H,W,C) float tensor batch to an mp4 in the temp dir.

    audio_path: optional wav to mux in.
    scale_to: optional (width, height) to rescale the video to.
    Returns a dict usable by the frontend via the /view endpoint.
    """
    frames = (images.cpu().numpy().clip(0.0, 1.0) * 255.0).astype(np.uint8)
    batch, height, width = frames.shape[0], frames.shape[1], frames.shape[2]

    # h264 requires even dimensions
    even_w, even_h = width - (width % 2), height - (height % 2)
    if (even_w, even_h) != (width, height):
        frames = frames[:, :even_h, :even_w, :]
        width, height = even_w, even_h

    subfolder, out_dir = _temp_dir()
    filename = f"{tag}_{uuid.uuid4().hex[:8]}.mp4"
    out_path = os.path.join(out_dir, filename)

    cmd = [
        _get_ffmpeg(), "-y",
        "-f", "rawvideo",
        "-pix_fmt", "rgb24",
        "-s", f"{width}x{height}",
        "-r", str(fps),
        "-i", "-",
    ]
    if audio_path:
        cmd += ["-i", audio_path]

    if scale_to:
        target_w = scale_to[0] - (scale_to[0] % 2)
        target_h = scale_to[1] - (scale_to[1] % 2)
        if (target_w, target_h) != (width, height):
            cmd += ["-vf", f"scale={target_w}:{target_h}:flags=lanczos"]

    cmd += [
        "-c:v", "libx264",
        "-pix_fmt", "yuv420p",
        "-preset", "veryfast",
        "-crf", "19",
        "-movflags", "+faststart",
    ]
    if audio_path:
        cmd += ["-c:a", "aac", "-b:a", "192k", "-shortest"]
    cmd += [out_path]

    _pipe_frames_to_ffmpeg(cmd, frames, "encoding preview video")
    return {"filename": filename, "subfolder": subfolder, "type": "temp", "fps": fps}


def _pipe_frames_to_ffmpeg(cmd, frames, what):
    """Feed uint8 RGB(A) frames to ffmpeg's stdin.

    stderr goes to a temp file, never a pipe: an undrained stderr pipe fills,
    ffmpeg stops reading stdin, and the write below blocks forever (seen on
    Windows as a hung queue holding a 48-byte mp4).
    """
    import tempfile

    with tempfile.TemporaryFile() as errf:
        try:
            proc = subprocess.Popen(cmd, stdin=subprocess.PIPE,
                                    stdout=subprocess.DEVNULL, stderr=errf)
        except FileNotFoundError:
            raise RuntimeError(
                f"ffmpeg was not found ({cmd[0]}), so {what} is impossible. Install the "
                "imageio-ffmpeg package from requirements.txt, or put ffmpeg on PATH.")
        try:
            for i in range(frames.shape[0]):
                rgb = frames[i]
                if rgb.shape[2] == 4:
                    rgb = rgb[:, :, :3]
                proc.stdin.write(np.ascontiguousarray(rgb).tobytes())
            proc.stdin.close()
            code = proc.wait(timeout=600)
        except (BrokenPipeError, OSError):
            # ffmpeg exited early; its own message in errf says why
            code = proc.wait(timeout=60)
        except subprocess.TimeoutExpired:
            proc.kill()
            raise RuntimeError(f"ffmpeg timed out after 10 minutes {what}; the process was killed.")
        if code != 0:
            errf.seek(0)
            # ffmpeg ran, so the cause is in its log; drop the version banner that buries it
            lines = [ln for ln in errf.read().decode(errors="ignore").splitlines()
                     if ln.strip() and not ln.startswith(("  lib", "ffmpeg version", "  built with",
                                                          "  configuration:"))]
            if code > 0x7FFFFFFF:
                code -= 1 << 32  # Windows reports negative exit codes as unsigned
            raise RuntimeError(f"ffmpeg failed {what} (exit {code}):\n" + "\n".join(lines[-12:]))


class AijigyasaVideoCompare:
    """Compare two image sequences as synced videos with a wipe slider."""

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "images_a": ("IMAGE",),
                "images_b": ("IMAGE",),
                "fps": ("FLOAT", {"default": 16.0, "min": 1.0, "max": 120.0, "step": 1.0}),
                "match_size": (["none", "b_to_a", "a_to_b"], {
                    "default": "none",
                    "tooltip": "Rescale one video to the other's resolution for a pixel-aligned compare (e.g. b_to_a scales the upscaled B down to original A).",
                }),
            },
            "optional": {
                "audio": ("AUDIO", {"tooltip": "Optional audio, muxed into both videos. Toggle sound in the preview."}),
            },
        }

    RETURN_TYPES = ()
    FUNCTION = "compare"
    OUTPUT_NODE = True
    CATEGORY = "🟡 AI Jigyasa/🎬 Video Preview"

    def compare(self, images_a, images_b, fps, match_size="none", audio=None):
        audio_path = _save_audio_wav(audio) if audio is not None else None

        size_a = (images_a.shape[2], images_a.shape[1])  # (w, h)
        size_b = (images_b.shape[2], images_b.shape[1])
        scale_a = size_b if match_size == "a_to_b" else None
        scale_b = size_a if match_size == "b_to_a" else None

        video_a = _encode_video(images_a, fps, "a", audio_path=audio_path, scale_to=scale_a)
        video_b = _encode_video(images_b, fps, "b", audio_path=audio_path, scale_to=scale_b)
        return {"ui": {"video_compare": [{"a": video_a, "b": video_b, "has_audio": bool(audio_path)}]}}


NODE_CLASS_MAPPINGS = {"AijigyasaVideoCompare": AijigyasaVideoCompare}
NODE_DISPLAY_NAME_MAPPINGS = {"AijigyasaVideoCompare": "Video Comparer"}
