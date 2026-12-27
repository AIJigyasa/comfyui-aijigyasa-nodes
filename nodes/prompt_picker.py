import json


def parse_entries(raw):
    """[{label, prompt}] from the hidden entries widget; anything malformed is reported, not guessed."""
    try:
        data = json.loads(raw or "[]")
    except ValueError as e:
        raise RuntimeError(f"Prompt Picker's saved options are not valid JSON ({e}); re-add the options on the node.")
    if not isinstance(data, list):
        raise RuntimeError("Prompt Picker's saved options are not a list; re-add the options on the node.")
    out = []
    for i, e in enumerate(data):
        if not isinstance(e, dict):
            raise RuntimeError(f"Prompt Picker option {i + 1} is malformed; re-add it on the node.")
        out.append({"label": str(e.get("label", "")).strip(), "prompt": str(e.get("prompt", ""))})
    return out


class AijigyasaPromptPicker:
    """Choose a label from a dropdown; the prompt text saved under that label is the output."""

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                # the real list lives in the workflow (entries); the frontend keeps this dropdown in step with it
                "choice": ([""], {"tooltip": "Which option's prompt to output."}),
                "entries": ("STRING", {"default": "[]", "multiline": True}),
            },
        }

    RETURN_TYPES = ("STRING", "STRING")
    RETURN_NAMES = ("prompt", "label")
    FUNCTION = "pick"
    CATEGORY = "🟡 AI Jigyasa/💬 Prompt"

    @classmethod
    def VALIDATE_INPUTS(cls, choice, entries):
        # options are the user's own and change per workflow, so ComfyUI's fixed-list check cannot apply
        return True

    def pick(self, choice, entries):
        options = parse_entries(entries)
        labels = [e["label"] for e in options]
        if not options:
            raise RuntimeError("Prompt Picker has no options yet. Click '+ add option' on the node.")
        match = [e for e in options if e["label"] == choice]
        if not match:
            raise RuntimeError(f"Prompt Picker: '{choice}' is not one of its options ({', '.join(labels)}). "
                               "It was probably renamed or deleted; pick one from the dropdown.")
        if len(match) > 1:
            raise RuntimeError(f"Prompt Picker has {len(match)} options named '{choice}'; rename one so the "
                               "dropdown can tell them apart.")
        prompt = match[0]["prompt"]
        if not prompt.strip():
            # an empty prompt downstream is easy to miss and wastes a whole render
            raise RuntimeError(f"Prompt Picker option '{choice}' has no prompt text. Type one on the node.")
        return {"ui": {"text": [choice]}, "result": (prompt, choice)}


NODE_CLASS_MAPPINGS = {"AijigyasaPromptPicker": AijigyasaPromptPicker}
NODE_DISPLAY_NAME_MAPPINGS = {"AijigyasaPromptPicker": "Prompt Picker"}
