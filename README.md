# 鉄塔請負 ── Tower Contract

**日本語** | [English](README.en.md)

完全ロボット化された送電鉄塔の工事現場で、あなたは**現場監督**。
ロボット・自動運転クレーン・資材運搬車に指示を出し、要所だけは自分の手で操作して、鉄塔の基礎と1段目を建てます。1回6〜8分。

![組立中の現場](docs/images/erection.gif)

| 基礎の据付（±5mmに合わせる） | 主柱の介錯（振れの端で引く） | 吊り荷の照合（違ったら差し戻す） |
|---|---|---|
| ![基礎](docs/images/foundation.jpg) | ![介錯](docs/images/swing.jpg) | ![照合](docs/images/check.jpg) |

| 合いマーク点検（締め忘れを探す） | 精算（ランクと報酬） |
|---|---|
| ![合いマーク](docs/images/marks.jpg) | ![精算](docs/images/result.jpg) |

## どんなゲーム？

- 実寸の送電鉄塔（根開き8m、1段5m、部材16本）を、**基礎 → 資材の自動運搬 → 1段目の組立 → 本締め → 合いマーク点検 → 完了検査**の順に建てます。
- プレイヤーがやるのは、監督としての指示（搬入順、吊り荷の照合、強風時の作業中止）と、要所の操作（基礎材の位置合わせ、主柱の吊り込み、本締め）。
- 失敗はちゃんと請求書に響きます: 取付間違い、締め忘れ、強風の中での作業、基礎の誤差。最後に是正費を引いた支払額と S〜D のランクが出ます。
- 継手1か所を物理計算（MuJoCo）のシノ・ボルトで仕上げる「継手の訓練」モードもあります。

> これはゲーム／シミュレーターです。実在の工事・安全・設計の判断には使わないでください。現場は**ゲーム用の簡略モデル**で、登場する案件・会社はすべて架空です。

## 遊び方

| キー | 操作 |
|---|---|
| Enter | 決定・許可・タイミング |
| X | 差し戻し（吊り荷の番号が図面と違うとき） |
| S | 作業中止・再開（風速10m/s以上は中止がルール） |
| ← → ↑ ↓ | 位置合わせ・選ぶ |
| 1 2 3 | 資材の搬入順 |
| Space | 合いマーク点検を終える |
| Tab | 早送り |
| マウス | ドラッグで視点を回す、ホイールでズーム（C で元に戻す） |
| Esc | 一時停止（タイトルに戻れる） |

最初に4枚の短い説明が出ます。画面のいちばん下には、そのとき使えるキーがいつも表示されます。

## ブラウザで遊ぶ

「基礎＋1段目」の [ブラウザ版](web/) は、PC版の3D現場と部材を使用し、基礎の据付から完了検査・精算まで遊べます。静的サイトとして配信でき、遊ぶ人はインストール不要です。キーボードとタッチ操作に対応します。継手の物理訓練は、下のPython版を使ってください。

開発者向けの起動・テスト手順は [Web版 README](web/README.md) を参照してください。

## インストール

必要なもの: **Python 3.10〜3.12**、git、OpenGL が使えるPC（普通のノートPCで動きます。GPUは不要）。

### Mac

```bash
git clone https://github.com/HisashiUehara/tower-robotics.git
cd tower-robotics
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
.venv/bin/python play.py
```

### Windows（PowerShell）

```powershell
git clone https://github.com/HisashiUehara/tower-robotics.git
cd tower-robotics
py -3.11 -m venv .venv
.venv\Scripts\pip install -r requirements.txt
.venv\Scripts\python play.py
```

### Linux（Ubuntu / Debian の例）

```bash
sudo apt install python3-venv git fonts-noto-cjk libgl1
git clone https://github.com/HisashiUehara/tower-robotics.git
cd tower-robotics
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
.venv/bin/python play.py
```

起動するとタイトル画面が出ます。「新しい工事: 基礎＋1段目を建てる」を選んで Enter。
`play.py --site` ですぐ工事から、`play.py --joint` で継手の訓練から始まります。

### うまく動かないとき

- **日本語が □ になる**: 日本語フォントが見つかっていません。Mac はヒラギノ、Windows は游ゴシック／メイリオ、Linux は `fonts-noto-cjk` を使います。
- **Python のバージョン**: MuJoCo の配布版が対応している 3.10〜3.12 を使ってください（開発は macOS ＋ Python 3.11 で確認）。
- **Windows・Linux**: 作者の手元では macOS でしか確かめていません。動いた・動かなかったを Issue で教えてもらえると助かります。

## 感想・不具合はIssueへ

遊んだ感想、「ここで詰まった」、不具合の報告は [Issues](../../issues) へどうぞ。テンプレート（感想／不具合）を用意しています。
不具合のときは OS、Python のバージョン、エラーメッセージ（ターミナルに出た文字）を書いてもらえると直しやすくなります。

## 開発者向け

```bash
.venv/bin/python -m pytest -q      # テスト（約50秒。自動プレイヤーがゲームを最後まで通す）
```

- しくみ・物理シミュレーター・今後の計画: [docs/TECHNICAL.md](docs/TECHNICAL.md)、[docs/PLAN.md](docs/PLAN.md)
- 主なコード: `towersim/site/`（基礎＋1段目のゲーム）、`towersim/game/`（継手の訓練）、`towersim/scene/`（3Dシーン）

## ライセンス

[MIT License](LICENSE)。使っているライブラリ: MuJoCo（Apache-2.0）、NumPy（BSD-3-Clause）、Pillow（MIT-CMU）、pygame-ce（LGPL-2.1）。
ライブラリは pip で別にインストールされ、このリポジトリには含まれていません。フォントはお使いのPCに入っているものを使います（同梱していません）。
