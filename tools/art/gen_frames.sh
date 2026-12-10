#!/usr/bin/env bash
# 用参考图锁定角色，逐张生成所有动画帧。
# 每张单独出图，因此完全不需要切图 —— 也就不存在 AI 帧边界不服从的问题。
set -u
cd "$(dirname "$0")"

REF="https://treg.to/m/XdUpE7h1gUKSAZlvnzDirEJ_uO65pzzT.png"
EP="replicate.image-gen.nano-banana-2-1"

gen() {
  local name="$1"; shift
  local prompt="$1"; shift
  local body
  body=$(python - "$prompt" "$REF" <<'PY'
import json, sys
prompt, ref = sys.argv[1], sys.argv[2]
print(json.dumps({
    "input": {
        "prompt": prompt,
        "image_input": [ref],
        "aspect_ratio": "1:1",
        "resolution": "1K",
        "output_format": "png",
    }
}))
PY
)
  echo ">> $name"
  treg call "$EP" --method POST --data "$body" --await --timeout 300 \
    > "gen_${name}.json" 2>"gen_${name}.err"
  python - "gen_${name}.json" "${name}" <<'PY'
import json, sys
try:
    d = json.load(open(sys.argv[1], encoding="utf-8"))
except Exception as e:
    print("  parse fail:", e); sys.exit(1)
def find_url(o):
    if isinstance(o, dict):
        for k in ("output", "url", "image_url"):
            if isinstance(o.get(k), str) and o[k].startswith("http"):
                return o[k]
        for v in o.values():
            r = find_url(v)
            if r: return r
    if isinstance(o, list):
        for v in o:
            r = find_url(v)
            if r: return r
    return None
u = find_url(d)
if not u:
    print("  no url:", json.dumps(d)[:300]); sys.exit(1)
open(sys.argv[1] + ".url", "w").write(u)
print("  ->", u)
PY
}

COMMON="Keep the character design identical to the reference: same yellow baseball cap, same yellow jacket with dark trim, same red insulated backpack box, dark grey trousers, yellow sneakers. Same flat vector cartoon style with bold clean outlines and simple cel shading. Single character only, no extra limbs, no duplicate limbs, no text, no background, isolated on pure white, feet at the bottom edge, character centered filling most of the frame."

gen run0 "Using the attached character reference, draw this SAME character in a running cycle frame, position 1 of 4 (CONTACT): full body, side view facing right, front leg reaching far forward with the knee bent, back leg extended straight behind, torso leaning slightly forward. ${COMMON}"

gen run1 "Using the attached character reference, draw this SAME character in a running cycle frame, position 2 of 4 (DOWN): full body, side view facing right, lowest crouched point of the run, both knees deeply bent, body compressed low, arms bent close to the chest. ${COMMON}"

gen run2 "Using the attached character reference, draw this SAME character in a running cycle frame, position 3 of 4 (PASSING): full body, side view facing right, one leg planted straight down under the body, the other knee lifted forward and up, arms swinging. ${COMMON}"

gen run3 "Using the attached character reference, draw this SAME character in a running cycle frame, position 4 of 4 (UP): full body, side view facing right, pushing off the ground, back leg folded up behind, front leg reaching forward, body rising. ${COMMON}"

gen jump "Using the attached character reference, draw this SAME character mid-jump in the air: full body, side view facing right, both knees tucked up toward the chest, arms raised, clearly off the ground. ${COMMON}"

gen hit "Using the attached character reference, draw this SAME character stumbling and about to fall after hitting an obstacle: full body, side view facing right, torso leaning far forward, arms flung out in front for balance, one leg stumbling. ${COMMON}"

echo "== all done =="
