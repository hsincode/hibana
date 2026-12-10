# 同梱フォント

欧文と数字に使う書体（Inter）を、外部への通信なしで配るために同梱している。#202 の参照元（別サイトのデザインシステム。リポジトリは非公開）と同じ書体で、同じ配布ファイルを使う（判断記録: #202）。日本語は端末の書体で表示する。

ID・コード・値などの等幅は、端末の等幅の書体で表示する（同梱しない）。#61 の Red Hat Mono と、#142 の Outfit は外した。

| ファイル                 | 書体          | ウェイト | 大きさ        | SHA-256                                                            |
| ------------------------ | ------------- | -------- | ------------- | ------------------------------------------------------------------ |
| `inter-latin-wght.woff2` | Inter（可変） | 100〜900 | 48,256 バイト | `3100e775e8616cd2611beecfa23a4263d7037586789b43f035236a2e6fbd4c62` |

## 出所

npm のパッケージ [`@fontsource-variable/inter`](https://www.npmjs.com/package/@fontsource-variable/inter) 5.3.0 の `files/inter-latin-wght-normal.woff2`（2026-12-10 に取得）。バイト列は変えていない。ファイル名だけを変えた。

| 元ファイル                            | SHA-256                                                            | 上流のリポジトリ              |
| ------------------------------------- | ------------------------------------------------------------------ | ----------------------------- |
| `fontsource-variable-inter-5.3.0.tgz` | `d26710dd38e7217484a1d47ee76c024977ec550548876f26d06ed1844af09a14` | https://github.com/rsms/inter |

パッケージは依存に足していない（`bun.lock` を変えないため。#142 の制約）。`npm pack @fontsource-variable/inter@5.3.0` で取得した tarball から、ファイルを取り出して置いた。

## ライセンス

SIL Open Font License 1.1。全文は `OFL-Inter.txt`（パッケージの `LICENSE` をそのまま置いたもの）。著作権表示に Reserved Font Name の指定は無い。

配る WOFF2 は、fontsource が元の書体から文字（「latin」の範囲）を絞ったもので、OFL の上では「Modified Version」にあたる。

## 文字の範囲

`styles/tokens.css` の `@font-face` の `unicode-range` は、パッケージの `wght.css` が同じファイルに付けている範囲と同じ。

```
U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD
```

範囲に無い文字（日本語、矢印の一部、⌘ など）は、`styles/tokens.css` の `--font` に並べた端末の書体で表示される。
