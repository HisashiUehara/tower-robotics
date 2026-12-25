# Tower Contract (鉄塔請負)

[日本語](README.md) | **English**

On a fully robotized transmission-tower construction site, you are the **site supervisor**.
You give orders to robots, a self-driving crane and autonomous haul vehicles, take the controls yourself at the key moments, and build the tower's foundation and first panel. One job takes about 6–8 minutes.

![The site during erection](docs/images/erection.gif)

| Set the footings (within ±5 mm) | Steady the leg on the tag line | Check the load against the drawing |
|---|---|---|
| ![Foundation](docs/images/foundation.jpg) | ![Tag line](docs/images/swing.jpg) | ![Check](docs/images/check.jpg) |

| Match-mark check (find missed bolts) | Settlement (rank and payment) |
|---|---|
| ![Marks](docs/images/marks.jpg) | ![Result](docs/images/result.jpg) |

## What is it?

- A real-scale lattice tower (8 m between legs, 5 m panel, 16 members) built in order: **foundation → autonomous material haul → first-panel erection → final tightening → match-mark check → completion inspection**.
- You supervise (delivery order, checking each lifted member, stopping work in strong wind) and operate the key steps yourself (aligning the footings, lifting and standing the legs, torquing the leg splices).
- Mistakes show up on the bill: a wrong member installed, bolts left untightened, working on in a strong wind, footing errors. You get the payment after correction costs and a rank from S to D.
- There is also a "joint training" mode where you finish one splice with a drift pin and bolts simulated in MuJoCo physics.

> This is a game / simulator. Do not use it for real construction, safety or design decisions. The site is a **simplified game model**, and all jobs and companies in it are fictional. The in-game text is in Japanese.

## Controls

| Key | Action |
|---|---|
| Enter | confirm / approve / timing |
| X | send the load back (its number does not match the drawing) |
| S | stop / resume work (the rule: stop at 10 m/s wind or more) |
| ← → ↑ ↓ | align / select |
| 1 2 3 | delivery order |
| Space | finish the match-mark check |
| Tab | fast-forward |
| Mouse | drag to orbit, wheel to zoom (C resets the view) |
| Esc | pause (you can return to the title) |

A four-page tutorial comes first, and the bottom line of the screen always lists the keys you can use right now.

## Browser edition

The [web edition](web/) uses the desktop 3D site and structural members for the foundation-to-settlement game. It has keyboard and touch controls and can be hosted as static files with no player-side installation. For physics-based joint training, use the Python edition below.

See the [web README](web/README.md) for local serving and tests.

## Install

You need **Python 3.10–3.12**, git, and a computer with OpenGL (an ordinary laptop is fine; no GPU needed).

### macOS

```bash
git clone https://github.com/HisashiUehara/tower-robotics.git
cd tower-robotics
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
.venv/bin/python play.py
```

### Windows (PowerShell)

```powershell
git clone https://github.com/HisashiUehara/tower-robotics.git
cd tower-robotics
py -3.11 -m venv .venv
.venv\Scripts\pip install -r requirements.txt
.venv\Scripts\python play.py
```

### Linux (Ubuntu / Debian)

```bash
sudo apt install python3-venv git fonts-noto-cjk libgl1
git clone https://github.com/HisashiUehara/tower-robotics.git
cd tower-robotics
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
.venv/bin/python play.py
```

The title screen opens. Choose 「新しい工事: 基礎＋1段目を建てる」 (new job: foundation and first panel) and press Enter.
`play.py --site` starts the job at once; `play.py --joint` opens the joint training.

### Troubleshooting

- **Japanese text shows as boxes**: no Japanese font was found. The game uses Hiragino on macOS, Yu Gothic / Meiryo on Windows, and `fonts-noto-cjk` on Linux.
- **Python version**: use 3.10–3.12, which MuJoCo's wheels support (developed on macOS with Python 3.11).
- **Windows and Linux**: so far it has only been tried on macOS. Please tell us in an Issue whether it works for you.

## Feedback and bugs: open an Issue

Impressions, "I got stuck here", and bug reports are all welcome in [Issues](../../issues); there are templates for feedback and for bugs.
For a bug, please include your OS, Python version and the error message printed in the terminal.

## For developers

```bash
.venv/bin/python -m pytest -q      # tests (~50 s; scripted players play the game to the end)
```

- How it works, the physics simulator and the plan (in Japanese): [docs/TECHNICAL.md](docs/TECHNICAL.md), [docs/PLAN.md](docs/PLAN.md)
- Main code: `towersim/site/` (the foundation + first panel game), `towersim/game/` (joint training), `towersim/scene/` (3D scene)

## License

[MIT License](LICENSE). Libraries used: MuJoCo (Apache-2.0), NumPy (BSD-3-Clause), Pillow (MIT-CMU), pygame-ce (LGPL-2.1).
They are installed separately by pip and are not included in this repository. Fonts come from your own system; none are bundled.
