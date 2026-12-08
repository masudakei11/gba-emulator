# GBA Emulator（スペース版）

ブラウザで自分の `.gba` / `.gb` / `.gbc` ROM ファイルを読み込んで遊べる Game Boy Advance / Game Boy エミュレータです。

現在の `index.html` は Muse スペース版を書き出した単一ファイル版で、タイル描画・サウンド・DMA・タイマー・割り込み・FLASH1M セーブ対応に加え、ROM ごとのセーブ永続化（localStorage）、ステートセーブ（3スロット）、早送り（2倍／4倍）を含みます。GitHub Pages ではこのファイルがそのまま動きます。

`src/` 以下と `test.mjs` は初期の v0.1 ローカル版コアで、参考として残しています。

> **重要**: 著作権のある ROM や BIOS は含んでいません。ROM は自分で用意してください。
> BIOS は使いません。BIOS の初期化処理を前提とせず、エントリポイント `0x08000000`、SP = `0x03007F00` などで CPU を直接起動する HLE 前提の実装です。そのため、BIOS の SWI 呼び出しや BIOS 経由の初期化に強く依存する ROM は正しく動かない場合があります。

## 起動方法

ES Modules を使うため、`file://` ではなく HTTP サーバ経由で開いてください。

```bash
cd gba-emulator
# どちらか一方
npx serve .
# または
python3 -m http.server 8000
```

ブラウザで `http://localhost:8000`（または表示された URL）を開き、ROM をファイル選択またはドラッグ＆ドロップで読み込み、Start を押してください。

## テスト

```bash
node test.mjs
```

メモリ読み書き、CPU の MOV/ADD/CMP/B/LDR/STR、Mode 3 へのピクセル書き込み（小さな機械語プログラムを実行）などを検証します。

## 操作

| 入力 | GBA |
|---|---|
| 矢印キー | 十字キー |
| X / Z | A / B |
| A / S | L / R |
| Enter / Shift | Start / Select |

## 対応状況

- 画面: 240×160 Canvas（拡大表示）、FPS / PC 表示、Start / Pause / Reset
- 実行ループ: 1 フレーム ≒ 280,896 cycles を目安に `requestAnimationFrame` 駆動、VCOUNT / DISPSTAT の VBlank フラグ更新、KEYINPUT 更新
- メモリ: EWRAM 256KB / IWRAM 32KB / IO 最小限（DISPCNT, DISPSTAT, VCOUNT, KEYINPUT）/ VRAM 96KB / Palette RAM / OAM / ROM 最大 32MB / SRAM はダミー領域
- 描画: Mode 3（15bit BGR ダイレクト）、Mode 4（パレット、ダブルバッファ切替）
- CPU (ARM): data processing（AND/EOR/SUB/RSB/ADD/ADC/SBC/RSC/CMP/CMN/ORR/MOV/BIC/MVN、shifter、条件コード、S ビット）、MUL/MLA、B/BL、BX、LDR/STR（byte/halfword 含む、pre/post index）、LDM/STM、SWI は HLE で最小限スキップ
- CPU (Thumb): 主要フォーマット（1–3, 5, 9–13 を中心に、4, 6–8, 14–19 も一部）の土台。未実装命令はログを出して停止しません

## 未対応一覧

- タイル系描画: Mode 0/1/2、Mode 5、スプライト（OBJ）、アフィン変換、ウィンドウ、ブレンディング、モザイク
- サウンド全般（PSG / Direct Sound）
- DMA、タイマー、割り込み（IRQ）の本格実装、HBlank 割り込み等
- セーブタイプ検出（Flash / EEPROM / SRAM の実動作）
- BIOS の実処理（SWI は最小限の HLE のみ）
- サイクル精度、未整列アクセスのローテーション等の厳密なハードウェア挙動
- Thumb / ARM の全命令（長乗算、コプロセッサ命令など一部は未実装）

## ファイル構成

```
index.html      Web UI
style.css
src/main.js     ブラウザ UI 配線
src/gba.js      システム統合（フレーム実行・描画・キー）
src/cpu.js      ARM7TDMI インタプリタ（ARM / Thumb）
src/memory.js   メモリマップ
test.mjs        Node ユニットテスト
```

## 次のステップ

1. タイル描画（Mode 0）とスプライト（OAM）描画
2. Thumb 完全対応と ARM 長乗算・例外処理の拡充
3. DMA / タイマー / IRQ の実装
4. サウンド（まず Direct Sound）
5. セーブタイプ検出（SRAM / Flash / EEPROM）と永続化
6. デバッガ UI（レジスタ表示、メモリビューア、ブレークポイント）
