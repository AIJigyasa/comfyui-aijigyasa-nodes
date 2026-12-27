import torch
import torch.nn.functional as F

# BT.601 RGB <-> YCbCr. Luma mean = brightness, chroma spread = saturation, so
# matching per-region mean/std in this space corrects both kinds of i2v drift.
_TO_YCC = torch.tensor([[0.299, 0.587, 0.114],
                        [-0.168736, -0.331264, 0.5],
                        [0.5, -0.418688, -0.081312]])
_TO_RGB = torch.linalg.inv(_TO_YCC)


def _stats(ycc, grid):
    """Per-region mean and std, shape (3, grid, grid) each."""
    x = ycc.permute(2, 0, 1).unsqueeze(0)  # (1,3,H,W)
    mean = F.adaptive_avg_pool2d(x, grid)[0]
    sq = F.adaptive_avg_pool2d(x * x, grid)[0]
    return mean, (sq - mean * mean).clamp_min(1e-6).sqrt()


def _smooth(seq, window):
    # centred moving average over time; correction must not flicker frame to frame
    if window <= 1:
        return seq
    k = window // 2
    padded = torch.cat([seq[:1].expand(k, *seq.shape[1:]), seq, seq[-1:].expand(k, *seq.shape[1:])])
    c = padded.cumsum(0)
    c = torch.cat([torch.zeros_like(c[:1]), c])
    return (c[2 * k + 1:] - c[:-2 * k - 1]) / (2 * k + 1)


def _sat(ycc):
    return ycc[..., 1:].pow(2).sum(-1).sqrt().mean().item()


class AijigyasaDriftGuard:
    """Undo the slow brightness/saturation drift of image-to-video, region by region."""

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "images": ("IMAGE",),
                "reference_frame": ("INT", {
                    "default": 0, "min": 0, "max": 100000,
                    "tooltip": "Frame whose look is correct (0 = first frame, normally the i2v start image).",
                }),
                "grid": ("INT", {
                    "default": 4, "min": 1, "max": 8,
                    "tooltip": "Regions per side. 1 = whole-image match (the old way). 4 = 4x4 regions, each matched to the same region of the reference.",
                }),
                "strength": ("FLOAT", {"default": 1.0, "min": 0.0, "max": 1.0, "step": 0.05}),
                "smoothing": ("INT", {
                    "default": 9, "min": 1, "max": 61, "step": 2,
                    "tooltip": "Frames averaged when measuring drift. Higher = steadier correction that ignores brief motion.",
                }),
                "max_correction": ("FLOAT", {
                    "default": 0.35, "min": 0.05, "max": 1.0, "step": 0.05,
                    "tooltip": "Limit on how far any region is pushed. Keeps real scene changes (a subject walking into a region) from being 'corrected' away.",
                }),
                "report_segments": ("INT", {
                    "default": 4, "min": 1, "max": 32,
                    "tooltip": "How many equal segments the report splits the clip into.",
                }),
            },
        }

    RETURN_TYPES = ("IMAGE", "STRING")
    RETURN_NAMES = ("images", "report")
    FUNCTION = "guard"
    CATEGORY = "🟡 AI Jigyasa/🎨 Color"

    def guard(self, images, reference_frame, grid, strength, smoothing, max_correction, report_segments):
        n, h, w, _ = images.shape
        notes = []
        ref_i = reference_frame
        if ref_i >= n:
            ref_i = 0
            notes.append(f"reference_frame {reference_frame} is past the clip's {n} frames; used frame 0 instead.")
        grid = max(1, min(grid, h, w))

        m = _TO_YCC.to(images.dtype)
        mi = _TO_RGB.to(images.dtype)
        means, stds = [], []
        for i in range(n):
            mu, sd = _stats(images[i].float() @ m.T, grid)
            means.append(mu)
            stds.append(sd)
        means, stds = torch.stack(means), torch.stack(stds)
        ref_mu, ref_sd = means[ref_i], stds[ref_i]
        means, stds = _smooth(means, smoothing), _smooth(stds, smoothing)

        lo, hi = 1.0 - max_correction, 1.0 + max_correction
        out = torch.empty_like(images)
        before, after = [], []
        for i in range(n):
            ycc = images[i].float() @ m.T
            gain = (ref_sd / stds[i]).clamp(lo, hi)
            shift = (ref_mu - means[i]).clamp(-max_correction, max_correction)
            # luma gain would stretch contrast, not brightness; keep it near 1
            gain[0] = gain[0].clamp(0.85, 1.15)
            # bilinear upsampling of the correction maps avoids visible region seams
            g = F.interpolate(gain.unsqueeze(0), size=(h, w), mode="bilinear", align_corners=False)[0]
            mu = F.interpolate(means[i].unsqueeze(0), size=(h, w), mode="bilinear", align_corners=False)[0]
            sh = F.interpolate(shift.unsqueeze(0), size=(h, w), mode="bilinear", align_corners=False)[0]
            g, mu, sh = (t.permute(1, 2, 0) for t in (g, mu, sh))
            fixed = (ycc - mu) * g + mu + sh
            res = ycc + strength * (fixed - ycc)
            out[i] = (res @ mi.T).clamp(0.0, 1.0).to(images.dtype)
            before.append((ycc[..., 0].mean().item(), _sat(ycc)))
            after.append((res[..., 0].mean().item(), _sat(res)))

        ref_y, ref_s = before[ref_i]
        lines = [f"Drift Guard: {n} frames, {grid}x{grid} regions, reference frame {ref_i}, strength {strength:g}."]
        segs = max(1, min(report_segments, n))
        for s in range(segs):
            a, b = s * n // segs, (s + 1) * n // segs
            bb = before[a:b]
            aa = after[a:b]
            avg = lambda xs, k: sum(x[k] for x in xs) / len(xs)  # noqa: E731
            pct = lambda v, r: (v - r) / r * 100 if r > 1e-6 else 0.0  # noqa: E731
            lines.append(
                f"  frames {a}-{b - 1}: brightness {pct(avg(bb, 0), ref_y):+.1f}% -> {pct(avg(aa, 0), ref_y):+.1f}%, "
                f"saturation {pct(avg(bb, 1), ref_s):+.1f}% -> {pct(avg(aa, 1), ref_s):+.1f}%")
        lines += [f"  note: {x}" for x in notes]
        report = "\n".join(lines)
        print("[AijigyasaDriftGuard] " + report)
        return {"ui": {"text": [report]}, "result": (out, report)}


NODE_CLASS_MAPPINGS = {"AijigyasaDriftGuard": AijigyasaDriftGuard}
NODE_DISPLAY_NAME_MAPPINGS = {"AijigyasaDriftGuard": "Drift Guard"}
