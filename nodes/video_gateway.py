try:
    from comfy_execution.graph import ExecutionBlocker
except Exception:
    ExecutionBlocker = None
    print("[AijigyasaVideoGateway] ExecutionBlocker unavailable — inactive gates "
          "will receive data (update ComfyUI for proper gating)")


class AijigyasaVideoGateway:
    """Route each queue run to a different output gate (round-robin).

    Inactive gates are execution-blocked, so the Video Combine nodes attached
    to them keep showing their previous generation.
    """

    _counters = {}  # unique_id -> runs so far

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "images": ("IMAGE",),
                "fps": ("FLOAT", {"default": 16.0, "min": 1.0, "max": 120.0, "step": 1.0}),
                "gate_count": ("INT", {"default": 3, "min": 2, "max": 4}),
                "mode": (["cycle", "manual"], {"default": "cycle"}),
                "manual_gate": ("INT", {"default": 1, "min": 1, "max": 4,
                                        "tooltip": "Gate used when mode is manual"}),
                "reset": ("BOOLEAN", {"default": False,
                                      "tooltip": "While on, the cycle restarts from gate 1"}),
            },
            "optional": {
                "audio": ("AUDIO",),
            },
            "hidden": {
                "unique_id": "UNIQUE_ID",
            },
        }

    RETURN_TYPES = ("IMAGE", "AUDIO", "FLOAT",
                    "IMAGE", "AUDIO", "FLOAT",
                    "IMAGE", "AUDIO", "FLOAT",
                    "IMAGE", "AUDIO", "FLOAT")
    RETURN_NAMES = ("images_1", "audio_1", "fps_1",
                    "images_2", "audio_2", "fps_2",
                    "images_3", "audio_3", "fps_3",
                    "images_4", "audio_4", "fps_4")
    FUNCTION = "route"
    OUTPUT_NODE = True
    CATEGORY = "🟡 AI Jigyasa/🔀 Logic & Flow"

    @classmethod
    def IS_CHANGED(cls, **kwargs):
        return float("nan")  # always re-run so the counter advances

    def route(self, images, fps, gate_count, mode, manual_gate, reset,
              audio=None, unique_id=None):
        key = str(unique_id)

        if reset:
            self._counters[key] = 0

        if mode == "manual":
            active = min(manual_gate, gate_count) - 1
        else:
            count = self._counters.get(key, 0)
            active = count % gate_count
            self._counters[key] = count + 1

        outputs = []
        for gate in range(4):
            if gate == active:
                outputs += [images, audio, fps]
            elif ExecutionBlocker is not None:
                blocker = ExecutionBlocker(None)
                outputs += [blocker, blocker, blocker]
            else:
                outputs += [images, audio, fps]

        next_gate = (active + 1) % gate_count if mode == "cycle" else active
        return {
            "ui": {"video_gateway": [{
                "active": active + 1,
                "next": next_gate + 1,
                "gate_count": gate_count,
            }]},
            "result": tuple(outputs),
        }


NODE_CLASS_MAPPINGS = {"AijigyasaVideoGateway": AijigyasaVideoGateway}
NODE_DISPLAY_NAME_MAPPINGS = {"AijigyasaVideoGateway": "Video Gateway Cycler"}
