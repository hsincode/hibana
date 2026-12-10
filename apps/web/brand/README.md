# アイコンと OGP 画像の元

`public/` の PNG は、ここにある元から書き出したもの（判断記録: #202。その前の版は #142）。手で描いた画像は無い。

| 元         | 書き出す先                                                                 | 中身                                                                                       |
| ---------- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `icon.svg` | `public/icon-512.png`（512×512）・`public/apple-touch-icon.png`（180×180） | 端まで塗ったアクセント色の地に、`public/favicon.svg` と同じ 2 つの星                       |
| `og.html`  | `public/og.png`（1200×630）                                                | ダークの地に、名前・説明と、サーバー一覧の「モデル別」の行を名前なしで写した図（4 色の行） |

## 書き出し方

```sh
cd apps/web
bun brand/render.ts
```

Playwright の Chromium（画面テストと同じもの）で元を開き、スクリーンショットを書き出す。欧文は同梱の Inter（`src/fonts/`）、日本語は端末の書体で描かれる。`og.html` は日本語の書体に Noto Sans CJK JP・Noto Sans JP・IPAPGothic をこの順で指定している。

## 書き出した環境

2026-12-10。Chromium 158.0.8127.88（`@playwright/test` 1.63.0）。この環境に Noto Sans CJK JP と Noto Sans JP は無く、日本語は IPAPGothic（`/usr/share/fonts/opentype/ipafont-gothic/ipagp.ttf`）で描かれた。同じ環境で 2 回書き出して、3 つの PNG が同じバイト列になることを確かめた。別の環境では日本語の書体が変わり、バイト列も変わり得る。
