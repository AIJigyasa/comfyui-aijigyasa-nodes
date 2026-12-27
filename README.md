# AI Jigyasa Nodes

17 ComfyUI nodes for video work, prompt batches and workflow housekeeping.
After installing they are listed under **🟡 AI Jigyasa** in the node menu.

## Install

Search for **AI Jigyasa Nodes** in ComfyUI Manager, or clone this repository into
`ComfyUI/custom_nodes/` and run, with ComfyUI's Python:

```
pip install -r requirements.txt
```

Restart ComfyUI.

Optional: face scoring in Smart Tail Frame uses OpenCV. Without it the node
scores sharpness only and says so in its report.

## Nodes

### 🎬 Video Preview
| Node | What it does |
|---|---|
| Video Comparer | Plays two clips in sync with a drag slider to compare them |
| Video Grid Viewer | Plays up to four takes side by side, in sync |

### ✂️ Video Edit
| Node | What it does |
|---|---|
| Video Trim Bridge | Trim slider in the node; passes the trimmed frames and audio on |
| Video Concat + Transition | Joins two clips with a transition |
| Freeze Frame Hold | Holds one frame for a chosen time |
| Smart Tail Frame | Picks a sharp frame with a clear face near the end of a clip, to start the next clip from |

### 🎨 Color
| Node | What it does |
|---|---|
| Color Grade Bridge | Temperature, tint, saturation and more with a live preview; can match a reference image |
| Drift Guard | Corrects the slow brightness and saturation drift of image-to-video, region by region |

### 💬 Prompt
| Node | What it does |
|---|---|
| Prompt Picker | Choose one saved prompt from a dropdown |
| Multi Prompt Queue | Runs a list of prompts, in order or at random, and ticks each as it finishes |
| Crossview Camera Prompt | Builds a camera-angle prompt for crossview LoRAs from three dropdowns |
| Notes | Multi-page notes with preview, checklists, search and export |

### 🔀 Logic & Flow
| Node | What it does |
|---|---|
| Video Gateway Cycler | Sends each run to the next of up to four outputs |
| Group Switch | Turns every group with the same name on or off (bypass or mute) |
| Execution Clock | Times the run and plays a tone when it ends |

### 💾 Storage and 🔑 Keys
| Node | What it does |
|---|---|
| Clip Vault | Keeps rendered clips on disk, with names and generation settings |
| API Key Vault | Stores API keys outside your workflows |

## What gets stored, and where

**API Key Vault**
- Keys are saved in `~/.aijigyasa_keys/api_keys.json`, outside ComfyUI. A workflow
  stores only the key's name and the chosen model.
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
