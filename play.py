"""鉄塔請負 — play the tower-joint contract game.

    .venv/bin/python play.py            # mountain site in the background
    .venv/bin/python play.py --no-site  # work cell only (lighter)
    .venv/bin/python play.py --ai summit  # start straight away with the AI doing the job
"""

import argparse

from towersim.game.contracts import CONTRACTS
from towersim.game.ui import GameUI

if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--no-site", action="store_true", help="hide the mountain site scenery")
    p.add_argument("--ai", choices=[c.key for c in CONTRACTS], help="let the AI take this contract at once")
    a = p.parse_args()
    start = (next(c for c in CONTRACTS if c.key == a.ai), True) if a.ai else None
    GameUI(with_site=not a.no_site).run(start)
