"""鉄塔請負 — play the tower contract game.

    .venv/bin/python play.py              # title: 基礎＋1段目（縦切り版）/ 継手の訓練
    .venv/bin/python play.py --site       # start the 基礎＋1段目 job straight away
    .venv/bin/python play.py --joint      # the joint-training contracts (old mode)
    .venv/bin/python play.py --ai summit  # joint training, with the AI doing the job
    .venv/bin/python play.py --no-site    # joint training without the mountain scenery (lighter)
"""

import argparse

from towersim.game.contracts import CONTRACTS
from towersim.game.ui import GameUI
from towersim.site.game import SiteGame

if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--site", action="store_true", help="start the 基礎＋1段目 job at once")
    p.add_argument("--joint", action="store_true", help="the joint-training contracts (old mode)")
    p.add_argument("--no-site", action="store_true", help="joint training: hide the mountain site scenery")
    p.add_argument("--ai", choices=[c.key for c in CONTRACTS], help="joint training: let the AI take this contract at once")
    a = p.parse_args()
    if a.joint or a.ai or a.no_site:
        start = (next(c for c in CONTRACTS if c.key == a.ai), True) if a.ai else None
        GameUI(with_site=not a.no_site).run(start)
    else:
        SiteGame().run("site" if a.site else None)
