NODE_CLASS_MAPPINGS = {}
NODE_DISPLAY_NAME_MAPPINGS = {}

from . import video_compare
from . import video_trim
from . import video_concat
from . import color_grade
from . import freeze_frame
from . import crossview_camera
from . import video_gateway
from . import clip_vault
from . import video_grid
from . import drift_guard
from . import smart_tail
from . import api_keys
from . import prompt_picker
from . import multi_prompt

for _mod in (video_compare, video_trim, video_concat, color_grade, freeze_frame,
             crossview_camera, video_gateway, clip_vault, video_grid, drift_guard, smart_tail, api_keys, prompt_picker,
             multi_prompt):
    NODE_CLASS_MAPPINGS.update(_mod.NODE_CLASS_MAPPINGS)
    NODE_DISPLAY_NAME_MAPPINGS.update(_mod.NODE_DISPLAY_NAME_MAPPINGS)
