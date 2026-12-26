# 鉄塔請負 / ブラウザ版

PC版「基礎＋1段目」（`play.py` → 新しい工事）を、ブラウザのキーボード・マウス・タッチで遊べます。3Dモデルとテクスチャは PC版の MuJoCo シーンから書き出したもので、描画は WebGL 2 です。Python や MuJoCo をブラウザでは動かしません。別モードの「継手の訓練」は PC版だけです。

画面・手順・演出・効果音・採点は `towersim/site/game.py`、`towersim/site/model.py`、`towersim/game/sound.py` を移植しています。

1. 4脚を据え付け、根開き・対角を確認して打設します。
2. 搬入順を決めます。届いた資材から組み立てられ、一車線の橋ではAGVがすれ違い待ちします。
3. 主柱の介錯・建て込みと、水平材・筋交い材の照合を行います。強風時は作業を中止します。
4. ロボットの本締め後に主柱のトルクを合わせ、合いマークの抜けを直します。
5. 完了検査で6項目を確認し、ランクと精算の内訳を見られます。

| 操作 | キーボード・マウス | タッチ |
| --- | --- | --- |
| 決定・各操作 | Enter / 矢印 / 1〜3 / X（差し戻し） | 画面のボタン |
| 作業中止・再開 | S | 画面のボタン |
| 早送り ×3（運搬・演出中） | F で切り替え | 画面のボタン |
| 見回す・寄る | ドラッグ・ホイール、C で元に戻す | ドラッグ・2本指 |
| 一時停止・音 | Esc・M | 右上のボタン |

## 起動・公開

Node.js 22.12以降で、リポジトリのルートから実行します。

```sh
cd web
npm ci
npm run dev
```

`npm run build` が出力する `web/dist/` を静的ホストへ置けば公開できます。遊ぶ人にインストール、ユーザー登録、ゲーム用サーバー、外部APIは不要です。WebGL 2とgzipのストリーミング展開に対応するブラウザが必要です。`site.scene.gz` は、サーバーが `Content-Encoding: gzip` を付けても付けなくても読めます。Chrome、Firefox、Safariの古い版やWebGLが無効な環境では起動できません。

### 公開ページの自動更新

公開ページは https://susumutomita.github.io/tower-robotics/ です（`susumutomita/tower-robotics` の `gh-pages` ブランチ）。このフォークの `main` か `feat/tower-contract-web` で `web/` が変わると、`.github/workflows/publish-web.yml` がテストとブラウザ通しテストを行い、通ったときだけ公開ページを更新します。ほかのリポジトリでは動きません。別の場所で公開する場合は、ワークフローの `if:` のリポジトリ名を変え、GitHub Pages の公開元を `gh-pages` ブランチにします。

## 延線（新線の延線）の縦切り版

`stringing.html` は、組み上がった50m級の鉄塔4基（3径間）に新しい電線を1条張る工事です。組立とは別の工事です。

1. 呼び線（6mmロープ）を、ドローンで飛ばすか、人が歩いて運ぶかを選びます。人力なら地図をタップして歩く道を決めます（水田・崖は通れず、川は橋か浅瀬だけ。道路を横切るなら見張り）。
2. 4基の金車にロープを通します（自動）。
3. エンジン場とドラム場の位置と向き、道路の上の防護を決めます。
4. 6mmロープで10mmワイヤを、10mmワイヤで新線を引きます。↑↓で延線速度を変えます。つなぎ目が金車を通るときは20m/分以下、新線は速すぎるとたるんで木に触れます。
5. 完了確認と精算（ランク）を見ます。

起動は組立と同じで、`npm run dev` のあと http://127.0.0.1:5173/stringing.html を開きます（タイトル画面の「組立（基礎＋1段目）へ」から組立にも移れます）。

- ステージ（地形・地物・候補地・線・延線機・風・請負額）は `assets/stages/stringing/three_span.json`、鉄塔の形は `assets/stages/towers/standard_50m.json` にあり、コードには数値を書いていません。
- ルールは PC版 `towersim/stringing/model.py` が基準で、`stringing-model.mjs` はその移植です。`npm test` が `stringing-parity.json`（PC版の答え）と突き合わせます。ステージやルールを変えたら、ルートから `PYTHONPATH=. .venv/bin/python web/stringing_parity.py > web/stringing-parity.json` で比較データを作り直します。
- ブラウザ通しテスト: `npm run build && npm run preview` で配信し、別のターミナルで `npm run test:stringing`。丁寧な人力・縦長タッチのドローン・雑な操作の3通りで最後まで遊び、雑だとランクが下がることを確かめます。

## 張替（既設の電線を張り替える）の縦切り版

`rewiring.html` は、2回線の鉄塔2基（1径間）で、1L（停止）の上相の電線を「延線できる状態」にする工事です。2L は送電中です。

1. 工法（吊金工法／延線金車工法）と、監視員を置くかを選びます。
2. ① 腕金の図で相を選び（1〜6）、K で検電、G で接地線を付けます。送電中の 2L に触れると事故です。
3. ② 道具を選び、③ 無線（W 巻け・H 止め・L 緩め・O よし）で隣の鉄塔と合図しながら ↑ で巻き取り、力が道具に移ったらクランプ装置を解体します。隣は聞き違えることがあるので、復唱を確かめます。
4. ④ スリーブの処理を正しい順番で選びます。吊金車が風で反転したら、風が弱まってから F で戻します。
5. ⑤ 延線金車の場所を選び、「緩め」で突風が来ます。振れ止めロープ（R）・巻き取り（↑）・作業中止（S）で 2L への接近を防ぎ、金車に入れて「よし」を確かめます。

起動は同じく `npm run dev` のあと http://127.0.0.1:5173/rewiring.html です。

- ステージは `assets/stages/rewiring/one_span.json`。ルールは PC版 `towersim/rewiring/model.py` が基準で、`rewiring-model.mjs` はその移植です。比較データの作り直しは、ルートから `PYTHONPATH=. .venv/bin/python web/rewiring_parity.py > web/rewiring-parity.json`。
- ブラウザ通しテスト: `npm run build && npm run preview` のあと `npm run test:rewiring`。
- 用語や手順で確認中のもの（大番・小番、クランプの種類、道具の使い分け、アーム先とポスト元の条件など）は、推測した決まりを入れていません（`docs/PLAN.md` の D-10）。

## 更新・検証

- `npm test`: 部材、基礎検査、搬入、強風、精算のテスト。PC版を同じ条件で動かした結果（完了検査、精算、AGVの位置と到着時刻、風速）との一致も確かめます。比較データを更新する場合はルートから `PYTHONPATH=. .venv/bin/python web/native_parity.py > web/native-parity.json` を実行します。
- ブラウザ通しテスト: `npx playwright-core install chromium` のあと、`npm run build && npm run preview` で配信し、別のターミナルで `npm run test:browser` を実行。デスクトップのキーボード・マウスと、スマホの縦向き・横向きのタッチ操作で最後まで遊び、失敗が精算に響くこと、視点操作と一時停止も確認します。`TOWER_URL` で対象URLを変更できます。
- `PYTHONPATH=. .venv/bin/python web/export_site.py`: PC版のシーン・部材を変更した際に、ルートから `site.scene.gz` と `design.mjs` を再生成。アセットを書き出すときにだけPythonとMuJoCoが必要です。
- 重い端末では、影の細かさ・更新間隔、解像度の順に自動で下げます。
- 乱数の列は PC版と異なるので、同じ操作でも同じ現場にはなりません。
- ゲーム専用の簡略モデルであり、実際の工事や安全判断には使えません。
