# AI Jigyasa Nodes

17 ComfyUI nodes for video work, prompt batches and workflow housekeeping.
After installing, find them under **🟡 AI Jigyasa** in the node menu.

| 🎬 Preview | ✂️ Edit and color | 💬 Prompt | 🔀 Flow, storage, keys |
|---|---|---|---|
| [Video Comparer](#video-comparer) | [Video Trim Bridge](#video-trim-bridge) | [Prompt Picker](#prompt-picker) | [Video Gateway Cycler](#video-gateway-cycler) |
| [Video Grid Viewer](#video-grid-viewer) | [Video Concat + Transition](#video-concat--transition) | [Multi Prompt Queue](#multi-prompt-queue) | [Group Switch](#group-switch) |
| | [Freeze Frame Hold](#freeze-frame-hold) | [Crossview Camera Prompt](#crossview-camera-prompt) | [Execution Clock](#execution-clock) |
| | [Color Grade Bridge](#color-grade-bridge) | [Notes](#notes) | [Clip Vault](#clip-vault) |
| | [Drift Guard](#drift-guard) | | [API Key Vault](#api-key-vault) |
| | [Smart Tail Frame](#smart-tail-frame) | | |

## Install

Search for **AI Jigyasa Nodes** in ComfyUI Manager, or clone this repository into
`ComfyUI/custom_nodes/` and run, with ComfyUI's Python:

```
pip install -r requirements.txt
```

Restart ComfyUI.

Optional: Smart Tail Frame uses OpenCV to find faces. Without it the node scores
sharpness only and says so in its report.

Video in this pack means a batch of `IMAGE` frames plus an `fps` value and,
where the node takes it, `AUDIO`. That is what Load Video and most video
decoders already give you.

---

## 🎬 Video preview

### Video Comparer

<img src="docs/images/video-comparer.png" width="366" alt="Video Comparer node with a drag slider between clip A and clip B">

Plays two clips in sync, one over the other. Drag across the picture to move the
divider: clip A is on the left, clip B on the right.

- **Use it for:** original against upscale, two seeds, before and after any pass.
- **Inputs:** `images_a`, `images_b`, optional `audio`, `fps`, `match_size`.
- **`match_size`:** `b_to_a` or `a_to_b` rescales one clip to the other's size so
  the pixels line up, for example an upscale against its source.
- **Controls:** play/pause and a seek bar.

### Video Grid Viewer

<img src="docs/images/video-grid.png" width="488" alt="Video Grid Viewer playing three takes side by side">

Plays up to four takes side by side, all on one clock.

- **Inputs:** `images_1` to `images_4`, each with optional audio, `fps`, `labels`.
- **`labels`:** comma-separated names for the tiles, such as `seed 1, seed 2, upscaled`.
- **Controls:** click a tile to enlarge it; each clip with audio has its own speaker button.

---

## ✂️ Video edit

These are bridges: they sit between two nodes, show the clip, and pass images,
audio and fps on. Changes to the widgets take effect on the next run.

### Video Trim Bridge

<img src="docs/images/video-trim.png" width="303" alt="Video Trim Bridge with a trim slider under the video">

Cuts frames off the start and end of a clip.

- **How:** drag the two blue handles. The preview plays only the selected range
  and shows the frame numbers and times.
- **Settings:** `start_frame`, `end_frame` (`-1` means the last frame).
- **Outputs:** the trimmed `images`, matching `audio`, and `fps`.

### Video Concat + Transition

<img src="docs/images/video-concat.png" width="303" alt="Video Concat node with a crossfade transition selected">

Joins clip A and clip B into one.

- **Inputs:** `images_a`, `images_b`, optional `audio_a`, `audio_b`.
- **`transition`:** cut, crossfade, dip to black or white, wipes and more.
- **`transition_seconds`:** how long the transition lasts.

### Freeze Frame Hold

<img src="docs/images/freeze-frame.png" width="303" alt="Freeze Frame Hold node settings and preview">

Holds one frame still for a set time, making the clip longer at that point.

- **`freeze_frame`:** which frame to hold (`-1` means the last).
- **`hold_seconds`:** how long to hold it.
- **`audio_mode`:** `silence_during_hold` inserts silence so sound stays in sync;
  `passthrough` leaves the audio as it is.

---

## 🎨 Color and continuity

### Color Grade Bridge

<img src="docs/images/color-grade.png" width="306" alt="Color Grade Bridge with sliders and a warm graded preview">

Grades a clip with a live preview, before anything re-renders.

- **Sliders:** temperature, tint, saturation, brightness, contrast, gamma.
- **Hold "original"** on the preview to compare with the ungraded clip.
- **`match_reference`:** turn it on and connect `reference` to match the clip's
  colors to that image before your own adjustments.

### Drift Guard

<img src="docs/images/drift-guard.png" width="820" alt="Drift Guard node with its report of brightness and saturation before and after">

Long image-to-video clips often darken, brighten or lose color over time. Drift
Guard measures each region against a reference frame and corrects it.

- **Where:** straight after decoding, before saving or continuing the clip.
- **Main settings:** `reference_frame` (0 is the first), `strength`,
  `max_correction` (the most it may change a region).
- **Outputs:** corrected `images` and a `report` showing the drift in each part of
  the clip before and after. Connect the report to **Preview as Text** to read it.

It corrects brightness and saturation. It does not repair changed shapes,
faces or detail.

### Smart Tail Frame

<img src="docs/images/smart-tail-frame.png" width="820" alt="Smart Tail Frame node and its report of which frame it picked">

When you continue a video from its last frame, a blurred last frame gives a
blurred next clip. This node picks a better one near the end.

- **How:** it looks at the last `search_last` frames and scores sharpness, plus
  faces in `sharp + face` mode. `lateness_bias` favors later frames.
- **Outputs:** `tail_frame` (feed this to the next image-to-video),
  `trimmed_images` (the clip to join), `frame_index` and a `report` saying why.

---

## 💬 Prompts and notes

### Prompt Picker

<img src="docs/images/prompt-picker.png" width="313" alt="Prompt Picker with two saved prompts and one selected">

Save several prompts under short names, then choose one from a dropdown.

- **How:** **+ add option**, type a name and the prompt. Pick it in `choice`.
- **Outputs:** `prompt` and `label` (the name, useful in filenames).

### Multi Prompt Queue

<img src="docs/images/multi-prompt-queue.png" width="364" alt="Multi Prompt Queue with two of four prompts ticked as done">

Runs a whole list of prompts, one per generation, and ticks each one when it
finishes.

- **How:** **+ add** prompts one by one, or **paste list**. Connect `prompt` to
  your text encoder and press **▶ queue all**.
- **`order`:** in order, or random without repeats.
- **■ stop** cancels the jobs this node queued. **↺ reset ticks** starts over.

Prompt Picker sends **one** prompt that you choose. Multi Prompt Queue works
through **all** of them.

### Crossview Camera Prompt

<img src="docs/images/crossview-camera.png" width="240" alt="Crossview Camera Prompt with three dropdowns">

Builds the prompt for crossview camera-angle LoRAs from three dropdowns:
left/right, height and distance. The output looks like:

```
crossview. new camera angle: slightly to the left, lower, closer.
```

### Notes

<img src="docs/images/notes.png" width="462" alt="Notes node with two pages and a checklist">

A notebook inside the workflow. It has no connections and does not affect the run.

- Multiple pages with color labels, and search across all of them.
- Formatted preview with headings, bold, code and clickable checklists.
- Lock against accidental edits, timestamp, text size.
- Copy, export to `.md`, import from `.md`.

---

## 🔀 Flow and timing

### Video Gateway Cycler

<img src="docs/images/video-gateway.png" width="218" alt="Video Gateway Cycler with numbered output gates">

One input, up to four outputs. Each run goes to the next one, so earlier results
stay on screen while you make new ones.

- **`gate_count`:** 2 to 4. **`mode`:** `cycle`, or `manual` with `manual_gate`.
- **`reset`:** start again from gate 1.
- **+ add combine:** attaches a Video Combine to a gate. This needs
  [VideoHelperSuite](https://github.com/Kosinkadink/ComfyUI-VideoHelperSuite).

### Group Switch

<img src="docs/images/group-switch.png" width="330" alt="Group Switch listing two group names, both active">

Turns parts of a workflow on and off. Give several groups the same title and one
switch controls all of them.

- **+** in the title bar adds a group name. **⚙** holds all on, all off, and
  "one at a time".
- **`when off`:** bypass or mute.
- Each row has its toggle, a button that jumps to the group, and one that removes
  it from the list (the group itself stays).

### Execution Clock

<img src="docs/images/execution-clock.png" width="255" alt="Execution Clock showing run time and the slowest nodes">

Times every run, lists the slowest nodes and plays a tone when it ends.

- **Settings:** tone, volume, whether to sound on errors, how many slow nodes to list.
- **`when done`:** optional. Connect any node's output to play the tone when that
  node finishes instead of at the end of the run.

---

## 💾 Storage and 🔑 keys

### Clip Vault

<img src="docs/images/clip-vault.png" width="412" alt="Clip Vault listing a stored clip with its details">

Keeps your renders, so a good take is not lost on the next run.

- **How:** connect `images` (and audio). Every run stores a clip under
  `ComfyUI/output/aijigyasa_vault/<vault_name>/`. Leave `images` unconnected to
  only read from the vault.
- **`select_clip`:** which clip to output; `0` is the newest.
- **One output per clip** (up to 16), to feed into the Comparer or Grid Viewer.
- **✎** renames a clip. Each shows its length, sampler settings and generation
  time when known. **✕** deletes one, **clear all** empties the vault.

### API Key Vault

<img src="docs/images/api-key-vault.png" width="346" alt="API Key Vault with three masked example keys">

Keeps API keys out of your workflows, so you can share a workflow without sharing
a key.

- **+ add key:** name, key and provider. Keys are shown only as dots and the last
  few characters.
- **`key` and `model`:** choose which to use; the model list comes from the provider.
- **Outputs:** `api_key` and `model`, to connect to the node that calls the API.
- **📁 move:** store the vault file in a different folder.

*The keys in the picture are made-up examples.*

---

## What gets stored, and where

**API Key Vault**
- Keys are saved in `~/.aijigyasa_keys/api_keys.json` by default, outside
  ComfyUI. A workflow stores only the key's name and the chosen model.
- On Windows the keys are encrypted to your Windows account. **On macOS and Linux
  they are only base64-encoded, not encrypted.**
- A key that has an environment variable name is set in ComfyUI's environment, so
  other custom nodes in the same ComfyUI can read it.
- A key is sent to its provider (OpenAI, Anthropic, Google or OpenRouter) to fetch
  the model list: once when you add it, and again when you press the refresh
  button. Otherwise it goes only to the node you connect it to.
- Do not connect `api_key` to a node that displays or saves text.

**Notes, Prompt Picker and Multi Prompt Queue** save their text inside the
workflow, so anyone you share the workflow with can read it.

**Clip Vault** writes video files to your ComfyUI folder.

**Video nodes** run ffmpeg to encode previews.

## Licence

MIT
