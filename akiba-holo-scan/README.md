# AKIHABARA HOLOGRAM CITY SCAN (SF高密度HUD版)

秋葉原駅（`lat: 35.698383, lon: 139.773072`）を中心とした半径約 1.2km 圏内の3Dワイヤーフレーム都市スキャン＆地下パルス追跡ビューアです。デスクトップ画面（1080p〜4K）の作戦司令室ブリーフィング用途を前提とした高密度SF計器HUDを搭載しています。

## ファイル構成

- `scripts/build_akiba_data.py` — 標高・建物・路線データ生成スクリプト（`--fallback` 対応）
- `data/terrain.json` — 地形標高グリッド（ローカルメートル座標系）
- `data/buildings.json` — 建物フットプリント・高さデータ（重複ID統合済み）
- `data/rail.json` — 地上・高架・地下鉄道路線および深度データ
- `public/index.html` — ビューア本体
- `public/css/hud.css` — デスクトップ固定SF HUDスタイル
- `public/js/shaders.js` — 壁登りスキャン用カスタムGLSLシェーダー
- `public/js/geometry.js` — `BufferGeometry` 結合メッシュ・等高線・地下パルス生成
- `public/js/camera.js` — `AUTO DIVE & TRACK` カメラ演出制御
- `public/js/hud.js` — Sparkline波形・方位レーダー・深度ゲージ・テレメトリログ制御
- `public/js/main.js` — Three.js レンダリングループ・WebGLコンテキスト復旧・`visibilitychange` 制御

## 起動手順

### 1. データ生成

オフライン／即時生成モード（フォールバックデータ）:

```bash
python scripts/build_akiba_data.py --fallback
```

オンライン取得モード（国土地理院標高タイル / Overpass API へ接続を試行し、失敗時は自動フォールバック）:

```bash
python scripts/build_akiba_data.py
```

### 2. HTTPサーバ配信・閲覧

プロジェクトルートでローカルHTTPサーバを起動し、ブラウザで `public/` を開きます。

```bash
python -m http.server 8000
```

ブラウザ（1080p〜4K デスクトップ環境推奨）で以下へアクセス:

- `http://localhost:8000/public/`

## ショートカット・操作一覧

| キー / 操作 | 機能 |
| :--- | :--- |
| `R` | `AUTO DIVE & TRACK`（`ORBIT` → `APPROACH` → `LOCK-ON TRACK`）を最初からリプレイ |
| `H` | HUDオーバーレイの表示／非表示切替 |
| マウスドラッグ / ホイール | 手動オービット・ズーム操作（操作開始で `MANUAL` モードへ移行） |
| `RESUME AUTO` ボタン | 手動操作から自動追尾（`APPROACH` → `LOCK-ON TRACK`）へ復帰 |
| `×0` / `×1` / `×2.5` / `×5` | 壁登りスキャン波形の掃引速度倍率をリアルタイム切替 |
| `NORMAL` / `THERMAL` / `WIRE_ONLY` | シェーダー表示モード切替 |
| `BLDG` / `CONTOUR` / `RAIL` / `SUB_NET` / `SCAN_WAVE` | 各レイヤーの表示トグル |

## データ出典テンプレート

実データ取得モード利用時および公開時の出典表記テンプレート:

- **地形（DEM）**: 国土地理院 標高タイル（`https://maps.gsi.go.jp/development/ichiran.html#dem`）
- **建物（3D都市モデル）**: 国土交通省 Project PLATEAU（CC BY 4.0） / OpenStreetMap（ODbL）
- **鉄道・地下路線**: 国土数値情報（N02 鉄道データ）/ OpenStreetMap（ODbL）

## 既知の制約

- **動作環境**: デスクトップ（1080p〜4K）専用レイアウトのため、スマートフォンや狭小画面向けのレスポンシブ／タッチUIは搭載していません。
- **WebGL必須**: ハードウェアアクセラレーション対応の WebGL 環境が必要です（コンテキスト喪失時は自動復旧バナーを表示します）。
- **Three.js CDN**: `public/index.html` の `importmap` 経由で `unpkg.com` から Three.js ESM モジュールを読み込むため、ブラウザ閲覧時にはインターネット接続が必要です。
- **フォールバックデータ**: `--fallback` 実行時または上流APIへ接続できない環境では、秋葉原周辺の主要ランドマーク・地形勾配・地下深度を再現した合成データで動作します。
