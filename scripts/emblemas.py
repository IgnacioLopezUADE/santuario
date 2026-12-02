# scripts/emblemas.py
# Baja los emblemas de elo oficiales del juego (vía CommunityDragon, que espeja los
# assets del cliente de LoL), les recorta el borde transparente y los achica a 128 px
# para que la página cargue rápido. Lo corre una sola vez el workflow "Bajar emblemas de elo".
import io
import sys
import urllib.request
from pathlib import Path

from PIL import Image

BASE = 'https://raw.communitydragon.org/latest/plugins/rcp-fe-lol-static-assets/global/default/images/ranked-emblem/emblem-{}.png'
TIERS = ['iron', 'bronze', 'silver', 'gold', 'platinum', 'emerald', 'diamond', 'master', 'grandmaster', 'challenger']
SIZE = 128
out = Path(sys.argv[1] if len(sys.argv) > 1 else 'img/ranks')
out.mkdir(parents=True, exist_ok=True)

for tier in TIERS:
    req = urllib.request.Request(BASE.format(tier), headers={'User-Agent': 'Mozilla/5.0 (santuario; github-actions)'})
    with urllib.request.urlopen(req, timeout=30) as r:
        img = Image.open(io.BytesIO(r.read())).convert('RGBA')
    bbox = img.getchannel('A').point(lambda a: 255 if a > 12 else 0).getbbox()
    img = img.crop(bbox)
    side = max(img.size)
    canvas = Image.new('RGBA', (side, side), (0, 0, 0, 0))
    canvas.paste(img, ((side - img.width) // 2, (side - img.height) // 2))
    canvas = canvas.resize((SIZE, SIZE), Image.LANCZOS)
    path = out / f'{tier}.png'
    canvas.save(path, optimize=True)
    print(f'{tier}: {path.stat().st_size // 1024} KB')
