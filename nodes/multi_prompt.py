import json

# what the frontend puts in "current" when every prompt is already ticked
ALL_DONE = "__done__"


def parse_items(raw):
    """[{id, text, done}] from the hidden entries widget."""
    try:
        data = json.loads(raw or "[]")
    except ValueError as e:
        raise RuntimeError(f"Multi Prompt's saved list is not valid JSON ({e}); re-add the prompts on the node.")
    if not isinstance(data, list) or not all(isinstance(e, dict) for e in data):
        raise RuntimeError("Multi Prompt's saved list is damaged; re-add the prompts on the node.")
    return [{"id": str(e.get("id", i)), "text": str(e.get("text", "")), "done": bool(e.get("done"))}
            for i, e in enumerate(data)]


class AijigyasaMultiPrompt:
    """A list of prompts, sent out one per run."""

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "order": (["in order", "random"], {"tooltip": "random never repeats a prompt until you reset"}),
                # both are filled by the node's panel
                "entries": ("STRING", {"default": "[]", "multiline": True}),
                "current": ("STRING", {"default": ""}),
            },
        }

    RETURN_TYPES = ("STRING",)
    RETURN_NAMES = ("prompt",)
    FUNCTION = "next_prompt"
    CATEGORY = "🟡 AI Jigyasa/💬 Prompt"

    def next_prompt(self, order, entries, current):
        items = parse_items(entries)
        usable = [e for e in items if e["text"].strip()]
        if not usable:
            raise RuntimeError("Multi Prompt has no prompts yet. Add some on the node.")
        if current == ALL_DONE:
            raise RuntimeError(f"Multi Prompt: nothing left to queue, all {len(usable)} prompts are done or "
                               "already queued. Press 'reset ticks' on the node to run them again.")
        if current:
            match = [e for e in usable if e["id"] == current]
            if not match:
                raise RuntimeError("Multi Prompt: the queued prompt was deleted or emptied before it ran.")
        else:
            # no panel involved (queued through the API): first one not ticked
            match = [e for e in usable if not e["done"]]
            if not match:
                raise RuntimeError(f"Multi Prompt: all {len(usable)} prompts are done.")
        return (match[0]["text"],)


NODE_CLASS_MAPPINGS = {"AijigyasaMultiPrompt": AijigyasaMultiPrompt}
NODE_DISPLAY_NAME_MAPPINGS = {"AijigyasaMultiPrompt": "Multi Prompt Queue"}
