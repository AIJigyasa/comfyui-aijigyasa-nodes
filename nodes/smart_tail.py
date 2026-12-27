import numpy as np
import torch
import torch.nn.functional as F

_LAPLACE = torch.tensor([[0.0, 1.0, 0.0], [1.0, -4.0, 1.0], [0.0, 1.0, 0.0]]).view(1, 1, 3, 3)
_cascade = None


def _face_detector():
    """OpenCV's bundled frontal-face cascade, or None if OpenCV is unavailable."""
    global _cascade
    if _cascade is None:
        try:
            import cv2
            _cascade = cv2.CascadeClassifier(cv2.data.haarcascades + "haarcascade_frontalface_default.xml")
            if _cascade.empty():
                _cascade = False
        except Exception:
            _cascade = False
    return _cascade or None


def _sharpness(gray):
    """Variance of the Laplacian: high when edges are crisp, low when motion-blurred."""
    return F.conv2d(gray[None, None], _LAPLACE).var().item()


def _largest_face(det, gray):
    """(x, y, w, h) of the biggest face in a 0..1 gray frame, or None."""
    import cv2
    img = (gray.numpy() * 255).astype(np.uint8)
    scale = 640.0 / max(img.shape)
    if scale < 1.0:
        img = cv2.resize(img, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)
    else:
        scale = 1.0
    faces = det.detectMultiScale(img, scaleFactor=1.1, minNeighbors=5, minSize=(24, 24))
    if len(faces) == 0:
        return None
    x, y, w, h = max(faces, key=lambda f: f[2] * f[3])
    return tuple(int(round(v / scale)) for v in (x, y, w, h))


class AijigyasaSmartTailFrame:
    """Pick the best continuation seed near the end of a clip instead of the literal last frame."""

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "images": ("IMAGE",),
                "search_last": ("INT", {
                    "default": 16, "min": 1, "max": 1000,
                    "tooltip": "How many frames from the end are candidates.",
                }),
                "mode": (["sharp + face", "sharpest only"], {
                    "default": "sharp + face",
                    "tooltip": "sharp + face prefers frames where a face is clearly visible; use sharpest only for shots without people.",
                }),
                "lateness_bias": ("FLOAT", {
                    "default": 0.15, "min": 0.0, "max": 1.0, "step": 0.05,
                    "tooltip": "Preference for later frames. Every frame dropped after the pick is motion the continuation never sees.",
                }),
            },
        }

    RETURN_TYPES = ("IMAGE", "IMAGE", "INT", "STRING")
    RETURN_NAMES = ("tail_frame", "trimmed_images", "frame_index", "report")
    FUNCTION = "pick"
    CATEGORY = "🟡 AI Jigyasa/✂️ Video Edit"

    def pick(self, images, search_last, mode, lateness_bias):
        n = images.shape[0]
        start = max(0, n - search_last)
        notes = []
        if search_last > n:
            notes.append(f"search_last {search_last} is longer than the clip; searched all {n} frames.")

        use_face = mode == "sharp + face"
        det = _face_detector() if use_face else None
        if use_face and det is None:
            notes.append("OpenCV face detector unavailable, so faces were not scored (sharpness only). "
                         "Install opencv-python in ComfyUI's python to enable it.")

        cands = []
        for i in range(start, n):
            gray = images[i, ..., :3].float() @ torch.tensor([0.299, 0.587, 0.114])
            sharp = _sharpness(gray)
            face = None
            face_sharp = 0.0
            if det is not None:
                face = _largest_face(det, gray)
                if face:
                    x, y, w, h = face
                    crop = gray[y:y + h, x:x + w]
                    if crop.shape[0] >= 3 and crop.shape[1] >= 3:
                        face_sharp = _sharpness(crop)
            cands.append({"i": i, "sharp": sharp, "face": face, "face_sharp": face_sharp})

        top_sharp = max(c["sharp"] for c in cands) or 1.0
        top_face = max((c["face_sharp"] * c["face"][2] * c["face"][3] for c in cands if c["face"]), default=0.0)
        span = max(1, n - 1 - start)
        for c in cands:
            s = c["sharp"] / top_sharp
            if det is not None and top_face > 0:
                # a frame with no face loses to any frame where the character is visible
                f = c["face_sharp"] * c["face"][2] * c["face"][3] / top_face if c["face"] else 0.0
                s = 0.4 * s + 0.6 * f
            c["score"] = (1 - lateness_bias) * s + lateness_bias * (c["i"] - start) / span
        best = max(cands, key=lambda c: c["score"])
        if det is not None and top_face == 0:
            notes.append(f"no face was found in frames {start}-{n - 1}; picked on sharpness alone.")

        i = best["i"]
        last = cands[-1]
        lines = [f"Smart Tail Frame: picked frame {i} of {n} (0-based), searched {start}-{n - 1}."]
        why = f"sharpness {best['sharp'] / top_sharp:.0%} of the sharpest candidate"
        if best["face"]:
            why += f", face {best['face'][2]}x{best['face'][3]}px"
        lines.append("  why: " + why + f", score {best['score']:.2f}")
        lines.append(f"  literal last frame {n - 1}: score {last['score']:.2f}, sharpness "
                     f"{last['sharp'] / top_sharp:.0%}" + (", face found" if last["face"] else ", no face"))
        if i < n - 1:
            lines.append(f"  trimmed_images ends at frame {i}: {n - 1 - i} trailing frame(s) removed so the "
                         "continuation starts exactly where this clip now ends.")
        lines += [f"  note: {x}" for x in notes]
        report = "\n".join(lines)
        print("[AijigyasaSmartTailFrame] " + report)
        return {"ui": {"text": [report]},
                "result": (images[i:i + 1].clone(), images[:i + 1], i, report)}


NODE_CLASS_MAPPINGS = {"AijigyasaSmartTailFrame": AijigyasaSmartTailFrame}
NODE_DISPLAY_NAME_MAPPINGS = {"AijigyasaSmartTailFrame": "Smart Tail Frame"}
