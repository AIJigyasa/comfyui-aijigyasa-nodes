class AijigyasaCrossviewCamera:
    """Build a crossview LoRA camera prompt from three dropdowns."""

    HORIZONTAL = [
        "same angle",
        "slightly to the left",
        "slightly to the right",
        "to the left",
        "to the right",
        "far to the left",
        "far to the right",
    ]
    VERTICAL = ["same height", "lower", "higher"]
    DISTANCE = ["same distance", "closer", "further"]

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "left_right": (cls.HORIZONTAL, {"default": "same angle"}),
                "top_bottom": (cls.VERTICAL, {"default": "same height"}),
                "distance": (cls.DISTANCE, {"default": "same distance"}),
            }
        }

    RETURN_TYPES = ("STRING",)
    RETURN_NAMES = ("prompt",)
    FUNCTION = "build"
    CATEGORY = "🟡 AI Jigyasa/💬 Prompt"

    def build(self, left_right, top_bottom, distance):
        prompt = f"crossview. new camera angle: {left_right}, {top_bottom}, {distance}."
        return (prompt,)


NODE_CLASS_MAPPINGS = {"AijigyasaCrossviewCamera": AijigyasaCrossviewCamera}
NODE_DISPLAY_NAME_MAPPINGS = {"AijigyasaCrossviewCamera": "Crossview Camera Prompt"}
