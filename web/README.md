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

## 更新・検証

- `npm test`: 部材、基礎検査、搬入、強風、精算のテスト。PC版を同じ条件で動かした結果（完了検査、精算、AGVの位置と到着時刻、風速）との一致も確かめます。比較データを更新する場合はルートから `PYTHONPATH=. .venv/bin/python web/native_parity.py > web/native-parity.json` を実行します。
- ブラウザ通しテスト: `npx playwright-core install chromium` のあと、`npm run build && npm run preview` で配信し、別のターミナルで `npm run test:browser` を実行。デスクトップのキーボード・マウスとスマホ幅のタッチ操作で最後まで遊び、失敗が精算に響くこと、視点操作と一時停止も確認します。`TOWER_URL` で対象URLを変更できます。
- `PYTHONPATH=. .venv/bin/python web/export_site.py`: PC版のシーン・部材を変更した際に、ルートから `site.scene.gz` と `design.mjs` を再生成。アセットを書き出すときにだけPythonとMuJoCoが必要です。
- 重い端末では、影の細かさ・更新間隔、解像度の順に自動で下げます。
- 乱数の列は PC版と異なるので、同じ操作でも同じ現場にはなりません。また、ブラウザ版は `towersim/site/scene.py` に書かれた太陽の向きと影を描くため、PC版より明るく見えます（PC版は `mj_camlight` を呼んでおらず、太陽光が反映されていません）。
- ゲーム専用の簡略モデルであり、実際の工事や安全判断には使えません。
